// The fake's product settings: the two lookups (a variant's inventory policy, a product's status) and the four mutations
// that change them, under the operation names the hub sends. A variant or product the fake doesn't hold reads null, as
// Shopify answers. Strict as Shopify's input is: the variant must belong to the product named, one variant per call here.
// Each needs its products permission. No npm packages (bundled into the hub's test build).
import type { FakeShopifyWriteUpstream } from '../server.js'
import { obj, userError, type FakeWriteOp } from './types.js'

export const fakeVariantPolicy: FakeWriteOp<'shopify.product.variant_policy'> = {
  key: 'shopify.product.variant_policy',
  kind: 'query',
  name: 'VariantInventoryPolicy',
  document: () => 'query VariantInventoryPolicy($id: ID!) { productVariant(id: $id) { id inventoryPolicy product { id } } }',
  root: 'productVariant',
  cost: () => 2,
  needs: 'read_products',
  run: (fake, v) => {
    const s = fake.selling.variants.get(String(v.id))
    return { productVariant: s ? { id: v.id, inventoryPolicy: s.policy, product: { id: s.productId } } : null }
  },
}

export const fakeProductStatus: FakeWriteOp<'shopify.product.status'> = {
  key: 'shopify.product.status',
  kind: 'query',
  name: 'ProductSellingStatus',
  document: () => 'query ProductSellingStatus($id: ID!) { product(id: $id) { id status } }',
  root: 'product',
  cost: () => 1,
  needs: 'read_products',
  run: (fake, v) => {
    const p = fake.selling.products.get(String(v.id))
    return { product: p ? { id: v.id, status: p.status } : null }
  },
}

function policyOp<K extends string>(key: K, name: string): FakeWriteOp<K> {
  return {
    key,
    kind: 'mutation',
    name,
    document: () => `mutation ${name}($productId: ID!, $variants: [ProductVariantsBulkInput!]!) {
      productVariantsBulkUpdate(productId: $productId, variants: $variants) { productVariants { id inventoryPolicy } userErrors { field message } }
    }`,
    root: 'productVariantsBulkUpdate',
    cost: () => 10,
    needs: 'write_products',
    run(fake: FakeShopifyWriteUpstream, variables, refuse) {
      const refused = (field: string[], message: string) => ({ productVariantsBulkUpdate: { productVariants: null, userErrors: [userError(field, message)] } })
      if (refuse) return refused(['variants'], 'Refused by fake write upstream (productVariantsBulkUpdate)')
      const variants = Array.isArray(variables.variants) ? variables.variants : []
      const v = obj(variants[0])
      if (variants.length !== 1 || Object.keys(v).sort().join() !== 'id,inventoryPolicy') return refused(['variants'], 'Not accepted by the fake')
      const s = fake.selling.variants.get(String(v.id))
      if (!s || s.productId !== variables.productId) return refused(['variants', '0', 'id'], 'Product variant does not exist')
      if (v.inventoryPolicy !== 'DENY' && v.inventoryPolicy !== 'CONTINUE') return refused(['variants', '0', 'inventoryPolicy'], 'Policy is not valid')
      s.policy = v.inventoryPolicy
      return { productVariantsBulkUpdate: { productVariants: [{ id: v.id, inventoryPolicy: s.policy }], userErrors: [] } }
    },
  }
}

function statusOp<K extends string>(key: K, name: string): FakeWriteOp<K> {
  return {
    key,
    kind: 'mutation',
    name,
    document: () => `mutation ${name}($product: ProductUpdateInput!) {
      productUpdate(product: $product) { product { id status } userErrors { field message } }
    }`,
    root: 'productUpdate',
    cost: () => 10,
    needs: 'write_products',
    run(fake: FakeShopifyWriteUpstream, variables, refuse) {
      const refused = (field: string[], message: string) => ({ productUpdate: { product: null, userErrors: [userError(field, message)] } })
      if (refuse) return refused(['product'], 'Refused by fake write upstream (productUpdate)')
      const input = obj(variables.product)
      if (Object.keys(input).sort().join() !== 'id,status') return refused(['product'], 'Not accepted by the fake')
      const p = fake.selling.products.get(String(input.id))
      if (!p) return refused(['id'], 'Product does not exist')
      if (input.status !== 'ACTIVE' && input.status !== 'DRAFT' && input.status !== 'UNLISTED') return refused(['status'], 'Status is not valid')
      p.status = input.status
      return { productUpdate: { product: { id: input.id, status: p.status }, userErrors: [] } }
    },
  }
}

export const fakeStopOverselling = policyOp('shopify.product.stop_overselling', 'ProductStopOverselling')
export const fakeAllowOverselling = policyOp('shopify.product.allow_overselling', 'ProductAllowOverselling')
export const fakePauseSelling = statusOp('shopify.product.pause_selling', 'ProductPauseSelling')
export const fakeResumeSelling = statusOp('shopify.product.resume_selling', 'ProductResumeSelling')
