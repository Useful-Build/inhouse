// Change one product's words (`write_products`): its title, description, tags and search listing, any of them in one
// `productUpdate`. The product is read first and the write is refused, `sent: 'no'`, unless every part it names is still
// the old one the card showed (`changed`; `already` when each has the new one; `not_found`). Shopify takes no
// compare-and-swap here, so a change in the moment between the two requests isn't seen.
//
// Shopify cleans a description's HTML as it saves it, so the new one can come back written another way: done means the title,
// tags and search listing read as asked and the description is no longer the old one.
//
// Docs read 2026-12-31 (Admin GraphQL 2026-10):
// - https://shopify.dev/docs/api/admin-graphql/latest/mutations/productUpdate
// - https://shopify.dev/docs/api/admin-graphql/latest/input-objects/ProductUpdateInput (`tags` replaces the whole list)
import { z } from 'zod'
import { newHiddenCharacter, newMarkup, PRODUCT_TAGS_MAX, PRODUCT_TEXT_MAX, sameHtml, sameTags } from '../../../../../shared/packs/ecommerce-shopify/product-text.ts'
import { finish, obj, PRODUCT_GID, refuse, unread } from './product'
import { rootOutcome, type ShopifyWriteOp } from './types'

const words = (max: number, lines = false) => z.strictObject({ from: z.string().max(max), to: z.string().max(max) })
  .refine(c => c.from !== c.to, 'Nothing changes')
  .refine(c => !newHiddenCharacter(c.from, c.to, lines), 'No hidden characters')
const Tag = z.string().min(1).max(PRODUCT_TAGS_MAX.chars)

export const ProductTextArgsSchema = z.strictObject({
  productId: z.string().regex(PRODUCT_GID),
  title: words(PRODUCT_TEXT_MAX.title).refine(c => c.to.trim() !== '' && c.to === c.to.trim(), 'A title, with no space around it').optional(),
  descriptionHtml: words(PRODUCT_TEXT_MAX.descriptionHtml, true).refine(c => newMarkup(c.from, c.to) === null, 'Plain formatting only').optional(),
  tags: z.strictObject({
    from: z.array(Tag).max(PRODUCT_TAGS_MAX.count),
    to: z.array(Tag.refine(t => t === t.trim() && !/[,\p{Cc}\p{Cf}]/u.test(t), 'One plain tag')).max(PRODUCT_TAGS_MAX.count)
      .refine(t => new Set(t.map(x => x.toLowerCase())).size === t.length, 'Each tag once'),
  }).refine(c => !sameTags(c.from, c.to), 'Nothing changes').optional(),
  // Empty: the shop set none, and Shopify shows the product's own title or description.
  seoTitle: words(PRODUCT_TEXT_MAX.seoTitle).optional(),
  seoDescription: words(PRODUCT_TEXT_MAX.seoDescription).optional(),
}).refine(a => Object.keys(a).length > 1, 'Name a part to change')
export type ProductTextArgs = z.infer<typeof ProductTextArgsSchema>

const TEXT_FIELDS = `id
    title
    descriptionHtml
    tags
    seo {
      title
      description
    }`
export const PRODUCT_TEXT_QUERY = `query ProductText($id: ID!) {
  product(id: $id) {
    ${TEXT_FIELDS}
  }
}`

type Text = { title: string; descriptionHtml: string; tags: string[]; seoTitle: string; seoDescription: string }

/** The product's words, or null when they don't read. A search listing the shop never set is empty. */
function textOf(node: unknown, id: string): Text | null {
  const n = obj(node)
  const seo = obj(n?.seo)
  if (n?.id !== id || seo === null || typeof n.title !== 'string' || typeof n.descriptionHtml !== 'string') return null
  if (!Array.isArray(n.tags) || !n.tags.every(t => typeof t === 'string')) return null
  const seoTitle = seo.title ?? ''
  const seoDescription = seo.description ?? ''
  if (typeof seoTitle !== 'string' || typeof seoDescription !== 'string') return null
  return { title: n.title, descriptionHtml: n.descriptionHtml, tags: n.tags as string[], seoTitle, seoDescription }
}

/** Every part the call names reads as its `side` value. */
const at = (now: Text, a: ProductTextArgs, side: 'from' | 'to'): boolean =>
  (a.title === undefined || a.title[side] === now.title)
  && (a.descriptionHtml === undefined || sameHtml(a.descriptionHtml[side], now.descriptionHtml))
  && (a.tags === undefined || sameTags(a.tags[side], now.tags))
  && (a.seoTitle === undefined || a.seoTitle[side] === now.seoTitle)
  && (a.seoDescription === undefined || a.seoDescription[side] === now.seoDescription)

export const editProductText: ShopifyWriteOp<ProductTextArgs, null> = {
  key: 'shopify.product.edit_text',
  scope: 'write_products',
  idempotent: false,
  args: ProductTextArgsSchema,
  lookup: {
    document: a => ({ query: PRODUCT_TEXT_QUERY, variables: { id: a.productId } }),
    decide: (data, a) => {
      if (data.product === null) return refuse('not_found')
      const now = textOf(data.product, a.productId)
      if (now === null) return unread
      return at(now, a, 'from') ? { ok: true, value: null } : refuse(at(now, a, 'to') ? 'already' : 'changed')
    },
  },
  document: a => ({
    query: `mutation ProductEditText($product: ProductUpdateInput!) {
  productUpdate(product: $product) {
    product {
      ${TEXT_FIELDS}
    }
    userErrors {
      field
      message
    }
  }
}`,
    variables: {
      product: {
        id: a.productId,
        ...(a.title === undefined ? {} : { title: a.title.to }),
        ...(a.descriptionHtml === undefined ? {} : { descriptionHtml: a.descriptionHtml.to }),
        ...(a.tags === undefined ? {} : { tags: a.tags.to }),
        ...(a.seoTitle === undefined && a.seoDescription === undefined ? {} : {
          seo: { ...(a.seoTitle === undefined ? {} : { title: a.seoTitle.to }), ...(a.seoDescription === undefined ? {} : { description: a.seoDescription.to }) },
        }),
      },
    },
  }),
  read: (data, a) => finish(
    rootOutcome(data.productUpdate, 'product', p => {
      const now = textOf(p, a.productId)
      return now !== null && at(now, { ...a, descriptionHtml: undefined }, 'to')
        && (a.descriptionHtml === undefined || !sameHtml(a.descriptionHtml.from, now.descriptionHtml))
    }),
    `text changed (product ${PRODUCT_GID.exec(a.productId)![1]})`,
  ),
}
