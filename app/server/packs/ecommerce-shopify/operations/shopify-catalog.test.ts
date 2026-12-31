// Prices, product text and collections as the server asks for them. Ways it can go wrong, written first:
// - a card leaves out an old or a new value, or two products' changes read as one;
// - a card takes more than 25 products (50 for a collection), or an Admin's own limit is ignored;
// - a price drops past the brand's limit because only the first product, or only a card and not a permission, is checked;
// - a script or an invisible character reaches the card, or a formatting-only change shows two equal texts;
// - one of these can be Always allowed, or needs an Admin's OK;
// - a compare-at price that shows no sale isn't pointed out.
import { env } from 'cloudflare:workers'
import { describe, expect, it } from 'vitest'
import { PRICE_DROP_SETTING, PRICE_DROPS, priceDropLimit } from '../../../../shared/contract/settings-table.ts'
import { factsView } from '../../../outbox/detail.ts'
import { outboxFacts } from '../../../outbox/facts.ts'
import { OPERATIONS } from '../../../outbox/operations/index.ts'
import { decideCore } from '../../../permissions/decide.ts'
import { resolve } from '../../../permissions/resolve.ts'
import type { CeilingFacts, Resolved, ResolveFacts, Verdict } from '../../../permissions/types.ts'
import { CollectionProductsArgsSchema, PRICE_PRODUCTS_MAX, PricesArgsSchema, ProductTextArgsSchema } from './shopify-catalog.ts'

const P = (n: number) => `gid://shopify/Product/${n}`
const V = (n: number) => `gid://shopify/ProductVariant/${n}`
const C = (n: number) => `gid://shopify/Collection/${n}`
const PRICES = 'shopify.product.change_prices', TEXT = 'shopify.product.edit_text', ADD = 'shopify.collection.add_products', REMOVE = 'shopify.collection.remove_products'

const facts = (o: Partial<ResolveFacts> = {}): ResolveFacts => ({
  nowMs: 1,
  accounts: { shopify: { accountId: 'shopify:store', connectedAtMs: 10, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: 'USD' }, slack: null },
  listedChannels: [], connections: [], largestPriceDrop: priceDropLimit(undefined), discounts: { percentMax: 50, usesMax: 1000, daysMax: 90 }, ...o,
})
const priced = (n: number, from: number, to: number) => ({ productId: P(n), variants: [{ variantId: V(n), price: { from, to } }] })
const many = (n: number) => ({ currency: 'USD', products: Array.from({ length: n }, (_, i) => priced(i + 1, 4000, 3200)) })
const products = (n: number) => ({ collectionId: C(301), productIds: Array.from({ length: n }, (_, i) => P(i + 1)) })

/** Every one of them, whoever asks and however few: an exact card to the person who asked. */
const ASKS = { verdict: 'exact', guardrail: 'customer', approver: 'asker' }

/** The verdict for a member with the suggested limits, or `over`'s. */
async function verdict(operation: typeof PRICES | typeof ADD | typeof TEXT, args: unknown, over: Partial<CeilingFacts> = {}, f = facts()): Promise<Verdict> {
  const r = await resolve(f, { operation, args })
  if ('refuse' in r) return r.refuse
  const d = OPERATIONS[operation].defaults.ceiling!
  const ceiling: CeilingFacts = { enabled: true, perDayMax: d.perDayMax, unitsMax: d.unitsMax, bulkThreshold: 5, batchMax: 500, loweredRev: 1, rev: 1, ...over }
  return decideCore({ ceiling: { [operation]: ceiling }, grants: [], allowOnceCount: 0, membersApprove: null }, { asker: { memberId: 'm_1', role: 'member' }, origin: 'chat', chatId: 'c_1', routine: null, nowMs: 1 } as never, r as Resolved)
}

describe('prices', () => {
  const two = PricesArgsSchema.parse({
    currency: 'USD',
    products: [
      { productId: P(5001), variants: [{ variantId: V(7001), price: { from: 4000, to: 3200 }, compareAt: { from: null, to: 4000 } }, { variantId: V(7002), compareAt: { from: 5000, to: null } }] },
      priced(5002, 1500, 1200),
    ],
  })

  it('shows every old and new price, under its product', () => {
    const e = OPERATIONS[PRICES]
    expect(e.card(two, facts())).toEqual({
      title: 'Change prices on 2 products',
      lines: ['Product 5001', 'Variant 7001: $40.00 → $32.00, compare-at none → $40.00', 'Variant 7002: compare-at $50.00 → none', 'Product 5002', 'Variant 5002: $15.00 → $12.00'],
    })
    expect(e.card(e.items!(two)[1]!, facts())).toEqual({ title: 'Change prices on product 5002', lines: ['Variant 5002: $15.00 → $12.00'] })
  })

  it('points out a compare-at price that shows no sale, only where both prices are on the card', () => {
    const line = (price: { from: number; to: number } | undefined, compareAt: { from: number | null; to: number | null }) =>
      OPERATIONS[PRICES].card(PricesArgsSchema.parse({ currency: 'USD', products: [{ productId: P(1), variants: [{ variantId: V(1), ...(price ? { price } : {}), compareAt }] }] }), facts()).lines[0]
    const flag = ', won’t show as a sale: the compare-at price isn’t above the price'
    expect(line({ from: 4000, to: 3200 }, { from: null, to: 3200 })).toBe(`Variant 1: $40.00 → $32.00, compare-at none → $32.00${flag}`)
    expect(line({ from: 4000, to: 3200 }, { from: null, to: 3000 })).toContain(flag)
    expect(line({ from: 4000, to: 3200 }, { from: null, to: 3201 })).not.toContain(flag)
    expect(line({ from: 4000, to: 3200 }, { from: 5000, to: null })).not.toContain(flag)
    expect(line(undefined, { from: 5000, to: 100 })).not.toContain(flag)
  })

  it('is one item for each product, each with its own prices', () => {
    const e = OPERATIONS[PRICES]
    const items = e.items!(two)
    expect(items.map(i => e.itemRow!(i))).toEqual([
      { ref: 'Product 5001', change: 'Variant 7001: $40.00 → $32.00, compare-at none → $40.00; Variant 7002: compare-at $50.00 → none' },
      { ref: 'Product 5002', change: 'Variant 5002: $15.00 → $12.00' },
    ])
    expect(items.map(i => e.args.safeParse(i).success)).toEqual([true, true])
    expect(e.itemLine(items[1]!, facts())).toBe('Product 5002 (store-a): Variant 5002: $15.00 → $12.00')
  })

  it('takes 25 products on a card, 26 only once an Admin raised the limit', async () => {
    expect(await verdict(PRICES, many(3))).toMatchObject(ASKS)
    expect(await verdict(PRICES, many(25))).toMatchObject(ASKS)
    expect(await verdict(PRICES, many(26))).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    expect(await verdict(PRICES, many(26), { unitsMax: 30 })).toMatchObject(ASKS)
    expect(PricesArgsSchema.safeParse(many(PRICE_PRODUCTS_MAX + 1)).success).toBe(false)
  })

  it('refuses a drop past the limit on any product, before anyone is asked, unless an Admin raised it', async () => {
    const deep = (to: number) => ({ currency: 'USD', products: [priced(1, 4000, 3900), priced(2, 4000, to)] })
    expect(await verdict(PRICES, deep(2000))).toMatchObject(ASKS)
    expect(await verdict(PRICES, deep(1999))).toEqual({
      verdict: 'refuse', reason: 'over_limit',
      detail: 'Variant 2 would go from $40.00 to $19.99. No price may drop by more than 50% here, so nothing was asked or sent. Tell the person: an admin can raise the largest price drop on Shopify’s page in Plugins > Connectors.',
    })
    expect(await verdict(PRICES, deep(1000), {}, facts({ largestPriceDrop: 75 }))).toMatchObject(ASKS)
    expect(await verdict(PRICES, deep(999), {}, facts({ largestPriceDrop: 75 }))).toMatchObject({ verdict: 'refuse' })
    expect(await verdict(PRICES, deep(0), {}, facts({ largestPriceDrop: 100 }))).toMatchObject(ASKS)
    // A rise from nothing is no drop.
    expect(await verdict(PRICES, { currency: 'USD', products: [priced(1, 0, 500)] })).toMatchObject(ASKS)
  })

  it('needs the shop\'s own currency', async () => {
    const eur = { accounts: { shopify: { ...facts().accounts.shopify!, currency: 'EUR' }, slack: null } }
    expect(await verdict(PRICES, many(1), {}, facts(eur))).toMatchObject({ verdict: 'refuse', reason: 'invalid_args' })
    expect(await verdict(PRICES, many(1), {}, facts({ accounts: { shopify: { ...facts().accounts.shopify!, currency: null }, slack: null } }))).toMatchObject({ reason: 'account_unavailable' })
  })

  it('the limit in force is half until an Admin picks another one from the list', () => {
    expect([undefined, null, '30%', 50, '0%'].map(priceDropLimit)).toEqual([50, 50, 50, 50, 50])
    expect(PRICE_DROPS.map(priceDropLimit)).toEqual([10, 25, 50, 75, 90, 100])
  })

  it('a change is checked against the limit the brand saved', async () => {
    const inForce = async () => (await outboxFacts({ db: env.DB, hubAccounts: async () => [] }).resolveFacts(1)).largestPriceDrop
    expect(await inForce()).toBe(50)
    const save = "INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_admin', 'req-drop')"
    await env.DB.prepare(save).bind(PRICE_DROP_SETTING, JSON.stringify('75%')).run()
    try { expect(await inForce()).toBe(75) } finally { await env.DB.prepare('DELETE FROM settings WHERE key = ?').bind(PRICE_DROP_SETTING).run() }
  })

  it.each([
    ['nothing named', [{ productId: P(1), variants: [{ variantId: V(1) }] }]],
    ['the same price', [priced(1, 100, 100)]],
    ['a product twice', [priced(1, 100, 90), { ...priced(1, 100, 90), variants: [{ variantId: V(2), price: { from: 1, to: 2 } }] }]],
    ['a variant twice', [priced(1, 100, 90), { ...priced(1, 100, 90), productId: P(2) }]],
    ['a part of a cent', [priced(1, 100, 90.5)]],
  ])('takes no call with %s', (_, list) => expect(PricesArgsSchema.safeParse({ currency: 'USD', products: list }).success).toBe(false))
})

describe('product text', () => {
  const e = OPERATIONS[TEXT]
  const card = (a: Record<string, unknown>) => e.card(ProductTextArgsSchema.parse({ productId: P(5001), ...a }), facts())

  it('shows the old and the new words of each part it changes', () => {
    expect(card({
      title: { from: 'Linen shirt', to: 'Relaxed linen shirt' },
      descriptionHtml: { from: '<p>A light shirt.</p>', to: '<p>A light shirt.</p><p>See <a href="https://shop.example/size">sizes</a>.</p>' },
      tags: { from: ['linen', 'summer'], to: [] }, seoTitle: { from: '', to: 'Linen shirt' },
    })).toEqual({
      title: 'Change the text of product 5001',
      lines: [
        'Title now: Linen shirt', 'New title: Relaxed linen shirt',
        'Description now: A light shirt.', 'New description: A light shirt. See <a href="https://shop.example/size">sizes</a>.',
        'Tags now: linen, summer', 'New tags: none', 'Search title now: none', 'New search title: Linen shirt',
      ],
    })
  })

  it('shows the HTML itself when only the formatting changes', () => {
    expect(card({ descriptionHtml: { from: '<p>Warm.</p>', to: '<h2>Warm.</h2>' } }).lines).toEqual(['Description now: <p>Warm.</p>', 'New description: <h2>Warm.</h2>'])
  })

  it.each([
    ['a script', { descriptionHtml: { from: '<p>a</p>', to: '<p>a</p><script>x()</script>' } }],
    ['an invisible character', { title: { from: 'a', to: 'a\u202eb' } }],
    ['a tag with a comma', { tags: { from: [], to: ['a, b'] } }],
    ['an empty title', { title: { from: 'a', to: '' } }],
    ['tags only in another order', { tags: { from: ['a', 'b'], to: ['B', 'a'] } }],
    ['no part', {}],
  ])('takes no call with %s', (_, a) => expect(ProductTextArgsSchema.safeParse({ productId: P(1), ...a }).success).toBe(false))
})

describe('collections', () => {
  it('names every product on the card and says they stay in the store', () => {
    const a = CollectionProductsArgsSchema.parse(products(2))
    expect(OPERATIONS[ADD].card(a, facts())).toEqual({ title: 'Add 2 products to collection 301', lines: ['Product 1', 'Product 2'] })
    expect(OPERATIONS[REMOVE].card(a, facts())).toEqual({ title: 'Remove 2 products from collection 301', lines: ['The products stay in the store.', 'Product 1', 'Product 2'] })
    expect(OPERATIONS[ADD].itemLine(a, facts())).toBe('Collection 301 (store-a): add product 1, product 2')
  })

  it('takes 50 products on a card, 51 only once an Admin raised the limit', async () => {
    expect(await verdict(ADD, products(50))).toMatchObject(ASKS)
    expect(await verdict(ADD, products(51))).toEqual({ verdict: 'refuse', reason: 'over_limit' })
    expect(await verdict(ADD, products(51), { unitsMax: 60 })).toMatchObject(ASKS)
  })
})

describe('all four', () => {
  it('always ask, a member too, and no card grows past the call it was made for', () => {
    for (const key of [PRICES, TEXT, ADD, REMOVE] as const) {
      const e = OPERATIONS[key]
      expect(e, key).toMatchObject({ memberMay: true, idempotent: false, coalesces: false, effects: { money: false, customer: true, destructive: false, access: false, unreviewed: false } })
      expect(e.defaults.grant, key).toBeNull()
    }
  })

  it('a card reads the store\'s names for every id it holds, or none', () => {
    const a = CollectionProductsArgsSchema.parse(products(2))
    const e = OPERATIONS[ADD]
    const wanted = e.facts!(a).variantIds
    expect(wanted).toEqual([C(301), P(1), P(2)])
    const found = wanted.map((id, i) => ({ id, found: true as const, product: `Name ${i}`, sku: undefined }))
    expect(e.detail!(a, factsView({ orders: null, variants: found }))).toEqual({ rows: [{ ref: 'Collection 301', product: 'Name 0' }, { ref: 'Product 1', product: 'Name 1' }, { ref: 'Product 2', product: 'Name 2' }] })
    expect(e.detail!(a, factsView({ orders: null, variants: found.slice(1) }))).toBeNull()
  })
})
