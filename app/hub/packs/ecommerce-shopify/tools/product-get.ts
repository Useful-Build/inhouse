import { z } from 'zod'
import type { ToolDef } from '../../../registry/registry'
import { CAPS, LIMITS, PRODUCT_GET, VARIANT_GID } from '../documents'
import { buildQuery } from '../search'
import { cap, capNullable, enumValue, fail, money, nextCursor, runQuery, within, zCursor, zHasNext, zId, zPage, type Cut } from '../shape'

const L = LIMITS.productGet
const PRODUCT_GID = /^gid:\/\/shopify\/Product\/[1-9][0-9]{0,19}$/

const input = z.strictObject({
  productId: z.string().regex(PRODUCT_GID).describe('The product\'s id, as products_search returns it.'),
  after: zCursor.optional().describe('nextCursor from the previous call, for the product\'s next variants.'),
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
        descriptionHtml: z.string(),
        tags: z.array(z.string()),
        seo: z.object({ title: z.string().nullable(), description: z.string().nullable() }),
        media: z.object({
          // A picture Shopify is still working on has no preview yet.
          nodes: z.array(z.object({ alt: z.string().nullable(), preview: z.object({ image: z.object({ url: z.string() }).nullable() }).nullable() })),
          pageInfo: zHasNext,
        }),
        variants: z.object({
          nodes: z.array(z.object({ id: zId.regex(VARIANT_GID), sku: z.string().nullable(), title: z.string(), price: z.string(), compareAtPrice: z.string().nullable() })),
          pageInfo: zPage,
        }),
      }),
    ),
  }),
})
type Data = z.infer<typeof parser>

/** Whole tags only, up to the caps: a tag cut short would be another tag. */
function tagsOf(all: readonly string[]): { tags: string[]; moreTags: boolean } {
  const tags: string[] = []
  let left: number = CAPS.tags
  for (const t of all) {
    const cut: Cut = { truncated: false }
    cap(cut, t, Math.min(CAPS.tag, left))
    if (cut.truncated || tags.length === L.tags) return { tags, moreTags: true }
    tags.push(t)
    left -= new TextEncoder().encode(JSON.stringify(t)).byteLength + 1
  }
  return { tags, moreTags: false }
}

function map(d: Data, productId: string) {
  const p = within(d.products.nodes, 1)[0]
  if (p === undefined) return { product: null, nextCursor: null }
  // Shopify ignores a filter it can't apply and answers with the whole catalogue.
  if (p.id !== productId) fail('another product')
  const currency = d.shop.currencyCode
  const cut: Cut = { truncated: false }
  const cutText: Cut = { truncated: false }
  const pictures = within(p.media.nodes, L.images).flatMap(m => (m.preview?.image ? [{ url: m.preview.image.url, alt: m.alt }] : []))
  return {
    product: {
      id: p.id,
      title: cap(cut, p.title, CAPS.fullTitle),
      status: enumValue(p.status),
      descriptionHtml: cap(cutText, p.descriptionHtml, CAPS.description),
      descriptionCut: cutText.truncated,
      ...tagsOf(p.tags),
      seoTitle: cap(cut, p.seo.title ?? '', CAPS.fullTitle),
      seoDescription: cap(cut, p.seo.description ?? '', CAPS.seoDescription),
      images: pictures.map(i => ({ url: cap(cut, i.url, CAPS.imageUrl), alt: capNullable(cut, i.alt, CAPS.imageAlt) })),
      moreImages: p.media.pageInfo.hasNextPage,
      variants: within(p.variants.nodes, L.variants).map(v => ({
        id: v.id,
        sku: capNullable(cut, v.sku, CAPS.sku),
        title: cap(cut, v.title, CAPS.variantTitle),
        price: money(v.price, currency),
        compareAtPrice: v.compareAtPrice === null ? null : money(v.compareAtPrice, currency),
      })),
      moreVariants: p.variants.pageInfo.hasNextPage,
      truncated: cut.truncated,
    },
    nextCursor: nextCursor(p.variants.pageInfo),
  }
}

export const productGet: ToolDef<Input> = {
  name: 'product_get',
  description:
    'Open one product by its id: title, status, descriptionHtml (its description with HTML tags), tags, seoTitle and seoDescription (the search ' +
    `listing; empty when the shop set none), up to ${L.images} pictures, and ${L.variants} variants at a time, each with id, sku, title, price and compareAtPrice ` +
    '(both in minor units; compareAtPrice is null when there is none). Pass nextCursor as `after` for more variants. Read it right before you propose a ' +
    'change to a product\'s text or prices: the change names the old values exactly as they are here. descriptionCut or moreTags: true means that part is ' +
    'too long to be shown whole, so it can\'t be changed from here. product: null means no product has that id.',
  mode: 'read',
  input,
  run: (ctx, i) => runQuery(
    ctx, PRODUCT_GET,
    { query: buildQuery([{ kind: 'eq', field: 'id', value: i.productId.slice(i.productId.lastIndexOf('/') + 1) }]), ...(i.after === undefined ? {} : { variantsAfter: i.after }) },
    parser, d => map(d, i.productId),
  ),
}

export const productGetParser = parser
