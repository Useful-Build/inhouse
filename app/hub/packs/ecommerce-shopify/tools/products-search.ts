import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, LIMITS, PRODUCTS_SEARCH, type Clause } from '../documents'
import { buildQuery } from '../search'
import { cap, capNullable, enumValue, fail, money, nextCursor, runQuery, within, zCursor, zId, zInt, zInventoryPolicy, zPage, type Cut } from '../shape'

const L = LIMITS.productsSearch

export const PRODUCT_STATUSES = ['active', 'draft', 'archived'] as const
/** A SKU or title may hold any printable character; a quote, a backslash or an unprintable one never reaches the quoted phrase. */
export const TEXT = /^[\p{L}\p{N}][^"\\\p{C}\p{Zl}\p{Zp}]{0,59}$/u

const PRODUCT_GID = /^gid:\/\/shopify\/Product\/[1-9][0-9]{0,19}$/

const VARIANT_GID = /^gid:\/\/shopify\/ProductVariant\/[0-9]{1,20}$/

const input = z.strictObject({
  productId: z.string().regex(PRODUCT_GID).optional().describe(`One product by id, with its variants ${L.oneProduct} at a time. Takes only \`after\` with it.`),
  text: z.string().regex(TEXT).optional().describe('Words in the product title, or a SKU.'),
  status: z.enum(PRODUCT_STATUSES).optional().describe('Only products with this status.'),
  stockBelow: z
    .number()
    .int()
    .min(-100_000)
    .max(100_000)
    .optional()
    .describe('Only products whose total inventory is below this number, sorted lowest first (1: out of stock or oversold).'),
  first: z.number().int().min(1).max(L.maxFirst).optional().describe(`Products per page, 1 to ${L.maxFirst} (default ${L.defaultFirst}).`),
  after: zCursor.optional().describe('nextCursor from the previous page, with the same filters.'),
}).refine(i => i.productId === undefined || (i.text === undefined && i.status === undefined && i.stockBelow === undefined && i.first === undefined), {
  message: 'productId takes only after',
})
type Input = z.infer<typeof input>

const parser = z.object({
  shop: z.object({ currencyCode: z.string() }),
  products: z.object({
    nodes: z.array(
      z.object({
        id: zId,
        title: z.string(),
        status: z.string(),
        totalInventory: zInt,
        tracksInventory: z.boolean(),
        variants: z.object({
          nodes: z.array(
            z.object({
              // Only a variant's id: twenty products' variants share one result, so its length is bounded.
              id: zId.regex(VARIANT_GID),
              sku: z.string().nullable(),
              title: z.string(),
              price: z.string(),
              inventoryQuantity: zInt.nullable(),
              inventoryPolicy: zInventoryPolicy,
              inventoryItem: z.object({ tracked: z.boolean() }),
            }),
          ),
          pageInfo: zPage,
        }),
      }),
    ),
    pageInfo: zPage,
  }),
})
type Data = z.infer<typeof parser>

export function clausesFor(i: Input): Clause[] {
  const c: Clause[] = []
  if (i.productId !== undefined) c.push({ kind: 'eq', field: 'id', value: i.productId.slice(i.productId.lastIndexOf('/') + 1) })
  if (i.text !== undefined) c.push({ kind: 'phrase', value: i.text })
  if (i.status !== undefined) c.push({ kind: 'eq', field: 'status', value: i.status })
  if (i.stockBelow !== undefined) c.push({ kind: 'below', field: 'inventory_total', value: i.stockBelow })
  return c
}

export function variablesFor(i: Input): Record<string, unknown> {
  const one = i.productId !== undefined
  const v: Record<string, unknown> = {
    first: one ? 1 : (i.first ?? L.defaultFirst),
    sortKey: i.stockBelow !== undefined ? 'INVENTORY_TOTAL' : 'TITLE',
    variants: one ? L.oneProduct : L.variants,
  }
  if (i.after !== undefined) v[one ? 'variantsAfter' : 'after'] = i.after
  const q = buildQuery(clausesFor(i))
  if (q !== undefined) v.query = q
  return v
}

function map(d: Data, first: number, variants: number, productId: string | undefined) {
  const one = productId !== undefined
  const currency = d.shop.currencyCode
  return {
    items: within(d.products.nodes, first).map(p => {
      // Shopify ignores a filter it can't apply and answers with the whole catalogue.
      if (one && p.id !== productId) fail('another product')
      const cut: Cut = { truncated: false }
      return {
        id: p.id,
        title: cap(cut, p.title, CAPS.title),
        status: enumValue(p.status),
        totalInventory: p.totalInventory,
        tracked: p.tracksInventory,
        variants: within(p.variants.nodes, variants).map(v => ({
          id: v.id,
          sku: capNullable(cut, v.sku, CAPS.sku),
          title: cap(cut, v.title, CAPS.variantTitle),
          price: money(v.price, currency),
          available: v.inventoryItem.tracked ? v.inventoryQuantity : null,
          oversell: v.inventoryPolicy === 'CONTINUE',
        })),
        moreVariants: p.variants.pageInfo.hasNextPage,
        truncated: cut.truncated,
      }
    }),
    // One product: the cursor pages its variants.
    nextCursor: one ? (d.products.nodes[0] === undefined ? null : nextCursor(d.products.nodes[0].variants.pageInfo)) : nextCursor(d.products.pageInfo),
  }
}

export const productsSearch: ToolDef<Input> = {
  name: 'products_search',
  description:
    'Search the product catalogue by text (words in the title or a SKU), status (active, draft, archived) or stock ' +
    '(stockBelow: total inventory below this number, for example 1 for out of stock or oversold, sorted lowest first). ' +
    `Returns at most \`first\` products (1 to ${L.maxFirst}, default ${L.defaultFirst}): id, title, status, total inventory, whether stock is ` +
    `tracked and up to ${L.variants} variants: id, sku, title, price in minor units, available (what can be sold, not on hand; ` +
    'negative when oversold; null when stock isn\'t tracked) and oversell (true: it keeps selling at zero). Pass nextCursor as ' +
    '`after` with the same filters for more. A product with moreVariants: true has more: call with only its id as productId to ' +
    `get its variants ${L.oneProduct} at a time. For stock by location of one SKU, use inventory_levels_get with that sku.`,
  mode: 'read',
  input,
  run: (ctx, i) => {
    const variables = variablesFor(i)
    return runQuery(ctx, PRODUCTS_SEARCH, variables, parser, d => map(d, variables.first as number, variables.variants as number, i.productId))
  },
}

export const productsSearchParser = parser
