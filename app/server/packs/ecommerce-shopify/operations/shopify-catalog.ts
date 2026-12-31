// The catalogue writes in the brand's connected Shopify store: prices, a product's words, and a collection's products.
// Every shopper sees the change at once (`customer`), so each one asks with an exact card, a member's own to approve, and
// "Always allow" never covers it. Every call names the old values beside the new ones: the card shows both, and
// the hub refuses the send when the store no longer has the old ones (hub/packs/ecommerce-shopify/write/ops/prices.ts,
// product-text.ts and collection.ts). None collects into a card: a card holds the one call it was made for, so it never
// grows past the operation's largest single call (25 products for prices, 50 for a collection, an Admin's to change).
//
// A price may drop by at most the brand's largest price drop (`t:price_drop`, half unless an Admin set another): a
// larger one is refused before anyone is asked, whoever would approve it. The call's deepest drop is part of its scope, so
// a limit lowered while a card waits stops its approval and its send (outbox/sql.ts `dropKept`).
import { z } from 'zod'
import { currencyDigits } from '../../../../shared/currency-digits.ts'
import { newHiddenCharacter, newMarkup, PRODUCT_TAGS_MAX, PRODUCT_TEXT_MAX, sameTags } from '../../../../shared/packs/ecommerce-shopify/product-text.ts'
import { ACTION_DETAIL_ROWS_MAX } from '../../../../shared/contract/actions.ts'
import { detailOf, PRODUCTS_UNREAD_TEXT, variantRow } from '../../../outbox/detail.ts'
import type { CardFactsView } from '../../../outbox/detail.ts'
import { countOf } from '../../../outbox/operations/count-words.ts'
import type { OperationEntry, ScopeOf } from '../../../outbox/operations/types.ts'
import type { ResolveFacts } from '../../../permissions/types.ts'
import { shopScope } from './shopify-order-tags.ts'
import { moneyWords } from './shopify-refund-create.ts'

const ProductId = z.string().regex(/^gid:\/\/shopify\/Product\/[1-9][0-9]{0,19}$/)
const VariantId = z.string().regex(/^gid:\/\/shopify\/ProductVariant\/[1-9][0-9]{0,19}$/)
const CollectionId = z.string().regex(/^gid:\/\/shopify\/Collection\/[1-9][0-9]{0,19}$/)
const num = (id: string) => id.slice(id.lastIndexOf('/') + 1)
const at = (f: ResolveFacts) => (f.accounts.shopify?.shop ? ` (${f.accounts.shopify.shop})` : '')
const distinct = (ids: readonly string[]) => new Set(ids).size === ids.length

const EFFECTS = { money: false, customer: true, destructive: false, access: false, unreviewed: false } as const
const shared = {
  connector: 'shopify', memberMay: true, reversible: true, idempotent: false, coalesces: false, effects: EFFECTS, unreadNote: PRODUCTS_UNREAD_TEXT,
} as const
/** The store's names for `ids`, one row each. */
const rowsFor = (ids: readonly string[], f: CardFactsView) => detailOf(ids.map(id => variantRow(f, id)))

// ---------- prices ----------

/** The most products a call takes, whatever an Admin's limit. */
export const PRICE_PRODUCTS_MAX = 50
/** A card has a row for each product and each variant: past this many it couldn't be read back. */
const PRICE_ROWS_MAX = ACTION_DETAIL_ROWS_MAX
const Minor = z.int().min(0).max(1_000_000_000)
const Price = z.strictObject({ from: Minor, to: Minor }).refine(c => c.from !== c.to, 'Nothing changes')
const CompareAt = z.strictObject({ from: Minor.nullable(), to: Minor.nullable() }).refine(c => c.from !== c.to, 'Nothing changes')

export const PricesArgsSchema = z.strictObject({
  /** The shop's own currency, whose minor units every amount is in. */
  currency: z.string().regex(/^[A-Z]{3}$/).refine(c => currencyDigits(c) !== undefined, 'Not a currency'),
  products: z.array(z.strictObject({
    productId: ProductId,
    variants: z.array(z.strictObject({ variantId: VariantId, price: Price.optional(), compareAt: CompareAt.optional() })
      .refine(v => v.price !== undefined || v.compareAt !== undefined, 'Name the price or the compare-at price to change')).min(1).max(PRICE_ROWS_MAX),
  })).min(1).max(PRICE_PRODUCTS_MAX),
})
  .refine(a => distinct(a.products.map(p => p.productId)), { path: ['products'], message: 'Each product once' })
  .refine(a => distinct(a.products.flatMap(p => p.variants.map(v => v.variantId))), { path: ['products'], message: 'Each variant once' })
  .refine(a => a.products.reduce((n, p) => n + 1 + p.variants.length, 0) <= PRICE_ROWS_MAX, { path: ['products'], message: `At most ${PRICE_ROWS_MAX} products and variants in one call` })
export type PricesArgs = z.infer<typeof PricesArgsSchema>
type PricedProduct = PricesArgs['products'][number]
type PricedVariant = PricedProduct['variants'][number]

const amountOf = (minor: number | null, currency: string) => (minor === null ? 'none' : moneyWords({ minor, currency }))
/** A shop shows a sale only while the compare-at price is above the price. */
const showsNoSale = (v: PricedVariant) => v.price !== undefined && v.compareAt !== undefined && v.compareAt.to !== null && v.compareAt.to <= v.price.to
/** "$40.00 → $32.00, compare-at none → $40.00": every price of one variant, old and new. */
const priceWords = (v: PricedVariant, currency: string) => [
  ...(v.price ? [`${amountOf(v.price.from, currency)} → ${amountOf(v.price.to, currency)}`] : []),
  ...(v.compareAt ? [`compare-at ${amountOf(v.compareAt.from, currency)} → ${amountOf(v.compareAt.to, currency)}`] : []),
  ...(showsNoSale(v) ? ['won’t show as a sale: the compare-at price isn’t above the price'] : []),
].join(', ')
const priceLines = (p: PricedProduct, currency: string) => p.variants.map(v => `Variant ${num(v.variantId)}: ${priceWords(v, currency)}`)

/** How far a price drops, in whole percent rounded up; 0 when it doesn't. */
const dropOf = (price: PricedVariant['price']) => (price === undefined || price.to >= price.from ? 0 : Math.ceil(((price.from - price.to) * 100) / price.from))
/** The first price that would drop by more than the brand allows, in the agent's words; null when none does. */
function tooDeep(a: PricesArgs, percent: number): string | null {
  for (const { variantId, price } of a.products.flatMap(p => p.variants)) {
    if (price === undefined || dropOf(price) <= percent) continue
    const words = `${amountOf(price.from, a.currency)} to ${amountOf(price.to, a.currency)}`
    return `Variant ${num(variantId)} would go from ${words}. No price may drop by more than ${percent}% here, so nothing was asked or sent. Tell the person: an admin can raise the largest price drop on Shopify’s page in Plugins > Connectors.`
  }
  return null
}

export const shopifyChangePrices: OperationEntry<PricesArgs> & { key: 'shopify.product.change_prices' } = {
  ...shared,
  key: 'shopify.product.change_prices',
  tool: 'shopify_product_change_prices',
  description: 'Change prices and compare-at prices of products in the connected Shopify store, each with its old and new value in the shop\'s currency (minor units, such as cents). Read product_get first and give `from` exactly as it is there; compareAt null means none. Name only what changes. Up to 25 products in one call unless an admin set another limit, and 100 products and variants together; make one call for all of them. Refused when a price changed since, or drops by more than the brand allows (half, unless an admin raised it). To undo, swap from and to. A person approves every one exactly.',
  promptWords: 'change prices and compare-at prices in the Shopify store',
  pageLine: 'Change product prices and compare-at prices in Shopify. Each one shows its old and new price.',
  args: PricesArgsSchema,
  scope: (a, f): ScopeOf => {
    const currency = f.accounts.shopify?.currency ?? null
    if (currency === null) return { refuse: 'account_unavailable', detail: 'The shop’s currency isn’t known yet, so nothing was asked or sent. Try again in a little while.' }
    if (a.currency !== currency) return { refuse: 'invalid_args', detail: `Prices have to be in the shop’s own currency, ${currency}, so nothing was asked or sent.` }
    const deep = tooDeep(a, f.largestPriceDrop)
    if (deep !== null) return { refuse: 'over_limit', detail: deep }
    const shop = shopScope('shopify.product.change_prices', f)
    const drop = Math.max(...a.products.flatMap(p => p.variants.map(v => dropOf(v.price))))
    return drop === 0 ? shop : { ...shop, drop: String(drop) }
  },
  records: a => a.products.length,
  units: a => a.products.length,
  unitsLabel: 'products',
  items: a => a.products.map(p => ({ currency: a.currency, products: [p] })),
  itemLine: (a, f) => a.products.map(p => `Product ${num(p.productId)}${at(f)}: ${priceLines(p, a.currency).join('; ')}`).join('. '),
  itemRow: a => ({ ref: a.products.map(p => `Product ${num(p.productId)}`).join(', '), change: a.products.flatMap(p => priceLines(p, a.currency)).join('; ') }),
  batchTitle: c => `Change prices on ${countOf(c.records, 'product', 'products')}`,
  facts: a => ({ orderIds: [], variantIds: a.products.flatMap(p => [p.productId, ...p.variants.map(v => v.variantId)]) }),
  detail: (a, f) => rowsFor(a.products.flatMap(p => [p.productId, ...p.variants.map(v => v.variantId)]), f),
  defaults: { grant: null, ceiling: { perDayMax: 200, unitsMax: 25 } },
  card: a => ({
    title: a.products.length === 1 ? `Change prices on product ${num(a.products[0]!.productId)}` : `Change prices on ${countOf(a.products.length, 'product', 'products')}`,
    lines: a.products.flatMap(p => [...(a.products.length === 1 ? [] : [`Product ${num(p.productId)}`]), ...priceLines(p, a.currency)]),
  }),
}

// ---------- a product's words ----------

const words = (max: number, lines = false) => z.strictObject({ from: z.string().max(max), to: z.string().max(max) })
  .refine(c => c.from !== c.to, 'Nothing changes')
  .refine(c => !newHiddenCharacter(c.from, c.to, lines), 'No control or invisible characters')
const Tag = z.string().min(1).max(PRODUCT_TAGS_MAX.chars)

export const ProductTextArgsSchema = z.strictObject({
  productId: ProductId,
  title: words(PRODUCT_TEXT_MAX.title).refine(c => c.to !== '' && c.to === c.to.trim(), 'A title, with no space around it').optional(),
  descriptionHtml: words(PRODUCT_TEXT_MAX.descriptionHtml, true)
    .refine(c => newMarkup(c.from, c.to) === null, 'Add only plain formatting, links and pictures: no scripts, styles, frames or forms the description doesn’t already have').optional(),
  /** The whole list, old and new: Shopify replaces it. */
  tags: z.strictObject({
    from: z.array(Tag).max(PRODUCT_TAGS_MAX.count),
    to: z.array(Tag.refine(t => t === t.trim() && !/[,\p{Cc}\p{Cf}]/u.test(t), 'No comma, surrounding space or invisible character in a tag')).max(PRODUCT_TAGS_MAX.count)
      .refine(t => distinct(t.map(x => x.toLowerCase())), 'Each tag once'),
  }).refine(c => !sameTags(c.from, c.to), 'Nothing changes').optional(),
  seoTitle: words(PRODUCT_TEXT_MAX.seoTitle).optional(),
  seoDescription: words(PRODUCT_TEXT_MAX.seoDescription).optional(),
}).refine(a => Object.values(a).filter(v => v !== undefined).length > 1, 'Name at least one part to change')
export type ProductTextArgs = z.infer<typeof ProductTextArgsSchema>

const or = (s: string) => (s === '' ? 'none' : s)
const PLAIN_MARKS = /<\/?(?:p|br|strong|b|em|i|u|span|div|h[1-6]|ul|ol|li)\s*\/?>/gi
const readable = (html: string) => html.replace(PLAIN_MARKS, ' ').replace(/\s+/g, ' ').trim()
/** A description as a person reads it: plain formatting left out, every link, picture and anything else in full. The HTML itself when only the formatting changes. */
const descriptions = (c: { from: string; to: string }) =>
  (readable(c.from) === readable(c.to) ? c : { from: readable(c.from), to: readable(c.to) })

/** Each part's old and new words, in the order the page shows them. */
function textParts(a: ProductTextArgs): { part: string; from: string; to: string }[] {
  return [
    ...(a.title ? [{ part: 'title', ...a.title }] : []),
    ...(a.descriptionHtml ? [{ part: 'description', ...descriptions(a.descriptionHtml) }] : []),
    ...(a.tags ? [{ part: 'tags', from: a.tags.from.join(', '), to: a.tags.to.join(', ') }] : []),
    ...(a.seoTitle ? [{ part: 'search title', ...a.seoTitle }] : []),
    ...(a.seoDescription ? [{ part: 'search description', ...a.seoDescription }] : []),
  ].map(p => ({ part: p.part, from: or(p.from), to: or(p.to) }))
}
const textChange = (a: ProductTextArgs) => textParts(a).map(p => `${p.part} “${p.from}” → “${p.to}”`).join('; ')

export const shopifyEditText: OperationEntry<ProductTextArgs> & { key: 'shopify.product.edit_text' } = {
  ...shared,
  key: 'shopify.product.edit_text',
  tool: 'shopify_product_edit_text',
  description: 'Change one product\'s title, description, tags or search listing (seoTitle, seoDescription) in the connected Shopify store. Read product_get first and give each `from` exactly as it is there (an empty search listing is ""); name only the parts that change. descriptionHtml is HTML: keep what the person didn\'t ask to change, and add only plain formatting, links and pictures. tags is the whole new list. Refused when any part changed since. To undo, swap from and to. A person approves every one exactly.',
  promptWords: 'change a product’s title, description, tags and search listing in the Shopify store',
  pageLine: 'Change a product’s title, description, tags and search listing in Shopify. Each part shows its old and new words.',
  args: ProductTextArgsSchema,
  scope: (_a, f) => shopScope('shopify.product.edit_text', f),
  records: () => 1,
  units: () => 1,
  unitsLabel: 'products',
  itemLine: (a, f) => `Product ${num(a.productId)}${at(f)}: ${textChange(a)}`,
  itemRow: a => ({ ref: `Product ${num(a.productId)}`, change: textChange(a) }),
  facts: a => ({ orderIds: [], variantIds: [a.productId] }),
  detail: (a, f) => rowsFor([a.productId], f),
  defaults: { grant: null, ceiling: { perDayMax: 200, unitsMax: 1 } },
  card: a => ({
    title: `Change the text of product ${num(a.productId)}`,
    lines: textParts(a).flatMap(p => [`${p.part.charAt(0).toUpperCase()}${p.part.slice(1)} now: ${p.from}`, `New ${p.part}: ${p.to}`]),
  }),
}

// ---------- a collection's products ----------

/** The most one call takes, whatever the limit (the hub's own bound). */
export const COLLECTION_PRODUCTS_MAX = 99
export const CollectionProductsArgsSchema = z.strictObject({
  collectionId: CollectionId,
  productIds: z.array(ProductId).min(1).max(COLLECTION_PRODUCTS_MAX).refine(distinct, 'Each product once'),
})
export type CollectionProductsArgs = z.infer<typeof CollectionProductsArgsSchema>

const collectionIds = (a: CollectionProductsArgs) => [a.collectionId, ...a.productIds]
const inCollection = {
  ...shared,
  args: CollectionProductsArgsSchema,
  records: () => 1,
  units: (a: CollectionProductsArgs) => a.productIds.length,
  unitsLabel: 'products',
  facts: (a: CollectionProductsArgs) => ({ orderIds: [], variantIds: collectionIds(a) }),
  detail: (a: CollectionProductsArgs, f: CardFactsView) => rowsFor(collectionIds(a), f),
  defaults: { grant: null, ceiling: { perDayMax: 200, unitsMax: 50 } },
} as const
const productLines = (a: CollectionProductsArgs) => a.productIds.map(id => `Product ${num(id)}`)
const productList = (a: CollectionProductsArgs) => productLines(a).join(', ').toLowerCase()
const LATER = 'Shopify finishes this a moment after it takes it in. When the answer is that it isn\'t clear whether it went through, read collection_get to see which products are in it before you say or propose anything more.'

export const shopifyCollectionAdd: OperationEntry<CollectionProductsArgs> & { key: 'shopify.collection.add_products' } = {
  ...inCollection,
  key: 'shopify.collection.add_products',
  tool: 'shopify_collection_add_products',
  description: `Add products to one collection in the connected Shopify store: up to 50 in one call unless an admin set another limit. Read collection_get first and name only products that aren't in it. Refused for an automatic collection (rules, other collections or an app fill it, even in part) or when one of them is in it by then. ${LATER} Undo it with shopify_collection_remove_products and the same arguments. A person approves every one exactly.`,
  promptWords: 'add products to a collection in the Shopify store',
  pageLine: 'Add products to a collection in Shopify that you fill by hand.',
  scope: (_a, f) => shopScope('shopify.collection.add_products', f),
  itemLine: (a, f) => `Collection ${num(a.collectionId)}${at(f)}: add ${productList(a)}`,
  itemRow: a => ({ ref: `Collection ${num(a.collectionId)}`, change: `add ${productList(a)}` }),
  card: a => ({ title: `Add ${countOf(a.productIds.length, 'product', 'products')} to collection ${num(a.collectionId)}`, lines: productLines(a) }),
}

export const shopifyCollectionRemove: OperationEntry<CollectionProductsArgs> & { key: 'shopify.collection.remove_products' } = {
  ...inCollection,
  key: 'shopify.collection.remove_products',
  tool: 'shopify_collection_remove_products',
  description: `Remove products from one collection in the connected Shopify store: up to 50 in one call unless an admin set another limit. The products themselves stay in the store. Read collection_get first and name only products that are in it. Refused for an automatic collection (rules, other collections or an app fill it, even in part) or when one of them has left it by then. ${LATER} Undo it with shopify_collection_add_products and the same arguments. A person approves every one exactly.`,
  promptWords: 'remove products from a collection in the Shopify store',
  pageLine: 'Remove products from a collection in Shopify that you fill by hand. The products stay in your store.',
  scope: (_a, f) => shopScope('shopify.collection.remove_products', f),
  itemLine: (a, f) => `Collection ${num(a.collectionId)}${at(f)}: remove ${productList(a)}`,
  itemRow: a => ({ ref: `Collection ${num(a.collectionId)}`, change: `remove ${productList(a)}` }),
  card: a => ({ title: `Remove ${countOf(a.productIds.length, 'product', 'products')} from collection ${num(a.collectionId)}`, lines: ['The products stay in the store.', ...productLines(a)] }),
}
