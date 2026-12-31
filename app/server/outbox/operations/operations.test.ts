// The operations (N9; M3-S1 adds tag_remove and draft_order.create) as `resolve` uses them. Ways it can fail: an argument outside the hub's strict shape gets
// through (a sixth tag, a comma in a tag, an order that isn't an order id, an extra key); a Slack post keeps a link or
// a control character, or is cut instead of refused; an unlisted channel resolves; the table's tool names drift.
import { describe, expect, it } from 'vitest'
import { TEXT_MAX } from '../../../shared/notify/bound.ts'
import { auditInputSha256 } from '../../../shared/protocol/index.ts'
import { resolve } from '../../permissions/resolve.ts'
import type { ResolveFacts } from '../../permissions/types.ts'
import { CONNECTED_TOOL_OPERATION, OWN_OPERATION, WRITE_OPERATIONS, isCeilingOperation, operationData } from '../../../shared/packs/installed.ts'
import { OPERATIONS, grantDefaults, operationForTool } from './index.ts'
import { TagAddArgsSchema, type TagAddArgs } from '../../packs/ecommerce-shopify/operations/shopify-order-tag-add.ts'
import type { OperationEntry } from './types.ts'
import { DraftOrderArgsSchema } from '../../packs/ecommerce-shopify/operations/shopify-draft-order-create.ts'
import { PostArgsSchema } from './slack-channel-post.ts'
import { fc, test } from '@fast-check/vitest'
import { ScopeKeyArgSchema } from '../../../shared/contract/audit.ts'
import { canonicalTags, TagSchema, tagsDigest } from '../../packs/ecommerce-shopify/operations/shopify-order-tags.ts'
import { tagKey } from '../../permissions/test-support.ts'
import { alwaysCoversText } from '../card.ts'
import { factsView, readCardFacts } from '../detail.ts'
import { RUSH_TAGS } from '../../permissions/test-arbitraries.ts'

const facts: ResolveFacts = {
  nowMs: 1,
  accounts: {
    shopify: { accountId: 'shopify:store', connectedAtMs: 10, connected: true, paused: false, label: 'Shopify (Store A)', shop: 'store-a', currency: null },
    slack: { accountId: 'mcp:teamslack', connectedAtMs: 20, connected: true, paused: false, label: 'Slack', shop: null, currency: null },
  },
  listedChannels: [{ id: 'C0123ABCD', name: 'Ops' }],
  connections: [],
  largestPriceDrop: 50,
  discounts: { percentMax: 50, usesMax: 1000, daysMax: 90 },
}

describe('shopify.order.tag_add', () => {
  const ok = (a: unknown) => TagAddArgsSchema.safeParse(a).success
  const one = (tags: unknown, extra: object = {}) => ({ orderIds: ['gid://shopify/Order/42'], tags, ...extra })
  it('takes 1 to 100 distinct orders and 1 to 5 distinct clean tags, nothing else', async () => {
    expect(ok(one(['vip', 'gift']))).toBe(true)
    expect(ok(one([]))).toBe(false)
    expect(ok(one(['a', 'b', 'c', 'd', 'e', 'f']))).toBe(false)
    expect(ok(one(['vip', 'VIP']))).toBe(false)
    expect(ok(one(['a,b']))).toBe(false)
    expect(ok(one([' vip']))).toBe(false)
    expect(ok(one(['v\u202eip']))).toBe(false)
    expect(ok(one(['x'.repeat(41)]))).toBe(false)
    expect(ok({ orderIds: ['gid://shopify/Customer/42'], tags: ['vip'] })).toBe(false)
    expect(ok({ orderIds: ['42'], tags: ['vip'] })).toBe(false)
    expect(ok(one(['vip'], { shop: 'other' }))).toBe(false)
    // M3-S1: the list form only (M2's single `orderId` is gone); 1 to 100, each once.
    expect(ok({ orderId: 'gid://shopify/Order/42', tags: ['vip'] })).toBe(false)
    expect(ok({ orderIds: [], tags: ['vip'] })).toBe(false)
    expect(ok({ orderIds: ['gid://shopify/Order/42', 'gid://shopify/Order/42'], tags: ['vip'] })).toBe(false)
    expect(ok({ orderIds: Array.from({ length: 100 }, (_, i) => `gid://shopify/Order/${i + 1}`), tags: ['vip'] })).toBe(true)
    expect(ok({ orderIds: Array.from({ length: 101 }, (_, i) => `gid://shopify/Order/${i + 1}`), tags: ['vip'] })).toBe(false)
  })
  it('resolves to the connected shop, one record and one unit per order, and its card in server words', async () => {
    const r = await resolve(facts, { operation: 'shopify.order.tag_add', args: one(['vip']) })
    // Stage 2 A4: the shop and the exact tag set's digest (`tagsDigest`), never the tag itself.
    expect(r).toMatchObject({ accountId: 'shopify:store', accountGen: 10, scope: { shop: 'store-a', tags: VIP_DIGEST }, scopeKey: `shop=store-a&tags=${VIP_DIGEST}`, records: 1, units: 1 })
    expect(OPERATIONS['shopify.order.tag_add'].card(one(['vip', 'gift']), facts)).toEqual({ title: 'Add 2 tags to order 42', lines: ['Tag: vip', 'Tag: gift'] })
    const many = { orderIds: [1042, 1043, 1044].map(n => `gid://shopify/Order/${n}`), tags: ['vip'] }
    expect(await resolve(facts, { operation: 'shopify.order.tag_add', args: many })).toMatchObject({ records: 3, units: 3 })
    expect(OPERATIONS['shopify.order.tag_add'].card(many, facts)).toEqual({ title: 'Tag 3 orders as “vip”', lines: ['Orders: 1042, 1043, 1044'] })
    const two = { orderIds: ['gid://shopify/Order/1042', 'gid://shopify/Order/1043'].map(n => `gid://shopify/Order/${n}`), tags: ['vip'] }
    expect(OPERATIONS['shopify.order.tag_add'].card(two, facts)).toEqual({ title: 'Tag 2 orders as “vip”', lines: ['Orders: 1042, 1043'] })
  })
  it('refuses an account that is gone, paused or has no shop', async () => {
    for (const shopify of [null, { ...facts.accounts.shopify!, paused: true }, { ...facts.accounts.shopify!, connected: false }, { ...facts.accounts.shopify!, shop: null }, { ...facts.accounts.shopify!, connectedAtMs: null }]) {
      expect(await resolve({ ...facts, accounts: { ...facts.accounts, shopify } }, { operation: 'shopify.order.tag_add', args: one(['vip']) }))
        .toEqual({ refuse: { verdict: 'refuse', reason: 'account_unavailable' } })
    }
  })
})

// Stage 1 M3-S1 (N21, N22). Ways it can go wrong: a multi-order call's items don't add up to the call or aren't the
// operation's own arguments; an item line drops an order, a tag or the shop (a collected call of 2 to 5 orders is one
// item, so its line must name every order); tag_remove's words say add; a draft's line or card drops a product, a
// quantity, the note or a tag; a draft takes a field that could reach a customer or hold stock.
// Stage 2 A4 (Fable M5, Neon 5): both tag operations' scope is the shop and one exact tag set, as a fixed-length digest.
// Ways it can fail, written first: a set Shopify treats as the same (another case, another order) gets another key, so
// a grant made on one card misses the next; a different set (one tag more or less, another tag) gets the same key, so a
// grant for VIP covers VIP and rush; the key grows with the tags and breaks the audit line's 200-character value; the two
// operations scope differently; "Always allow"'s words name other tags than the call's, or drop the rest still asking.
const VIP_DIGEST = 'f9505a739a8fb8e851942c3f973d4bbb'
describe('the tag scope (Stage 2 A4)', () => {
  const keyOf = async (key: 'shopify.order.tag_add' | 'shopify.order.tag_remove', tags: string[]) => {
    const r = await resolve(facts, { operation: key, args: { orderIds: ['gid://shopify/Order/42'], tags } })
    if (!('scopeKey' in r)) throw new Error(`refused: ${JSON.stringify(r)}`)
    return r.scopeKey
  }
  // Few distinct letters, so equal sets (by case and order) come up often; some non-Latin, where lower-casing still applies.
  const TAG = fc.constantFrom('vip', 'VIP', 'Vip', 'rush', 'RUSH', 'gift', 'Wholesale', 'wholesale', 'été', 'ÉTÉ', '会员')
  const tagSet = fc.uniqueArray(TAG, { minLength: 1, maxLength: 5, selector: t => t.toLowerCase() })

  it('pins the digest of "vip" (the tests\' `tagKey` and `VIP_DIGEST`) as SHA-256\'s first 128 bits, lower-case hex', async () => {
    expect(await tagsDigest(['vip'])).toBe(VIP_DIGEST)
    expect(await tagsDigest(['rush'])).toBe(RUSH_TAGS)
    expect(await tagKey()).toBe(`shop=store-a&tags=${VIP_DIGEST}`)
    expect(canonicalTags(['VIP', 'Rush', 'gift'])).toBe('gift,rush,vip')
    // Review round 1: composed and decomposed forms are one tag (NFC first), and so are the Kelvin sign and a K.
    expect(await tagsDigest(['caf\u00e9'])).toBe(await tagsDigest(['cafe\u0301']))
    expect(await tagsDigest(['\u212a-tag'])).toBe(await tagsDigest(['k-tag']))
    expect(await tagKey(['cafe\u0301'])).toBe(await tagKey(['caf\u00e9']))
  })

  test.prop([tagSet, tagSet])('two sets get one key exactly when Shopify would see the same tags, for both operations', async (a, b) => {
    const same = canonicalTags(a) === canonicalTags(b)
    for (const key of ['shopify.order.tag_add', 'shopify.order.tag_remove'] as const) {
      expect((await keyOf(key, a)) === (await keyOf(key, b)), `${key} ${JSON.stringify([a, b])}`).toBe(same)
    }
    expect(await keyOf('shopify.order.tag_add', a)).toBe(await keyOf('shopify.order.tag_remove', a))
    // The tests' own `tagKey` (permissions/test-support.ts) is the same key.
    expect(await tagKey(a)).toBe(await keyOf('shopify.order.tag_add', a))
  })

  test.prop([fc.uniqueArray(fc.string({ unit: fc.constantFrom('会', '員', 'É', 'é', 'Ж', '😀', 'a'), minLength: 1, maxLength: 40 }).filter(t => TagSchema.safeParse(t).success), { minLength: 1, maxLength: 5, selector: t => t.toLowerCase() })])(
    'the key is the same length whatever the tags (five 40-character non-Latin tags too), and the audit line takes it', async tags => {
      const key = await keyOf('shopify.order.tag_add', tags)
      expect(key).toMatch(/^shop=store-a&tags=[0-9a-f]{32}$/)
      expect(ScopeKeyArgSchema.safeParse(key).success).toBe(true)
    })

  it('says what Always allow covers with the call\'s own tags, and that other tags still ask', () => {
    const one = { orderIds: ['gid://shopify/Order/42'], tags: ['VIP'] }
    const three = { orderIds: ['gid://shopify/Order/42'], tags: ['VIP', 'Wholesale', 'Gift'] }
    const ORDERS = { one: 'order', many: 'orders' }
    // Review round 1: each tag quoted, so one tag "VIP and rush" can't read as two.
    expect(OPERATIONS['shopify.order.tag_add'].always!(one, facts)).toEqual({ what: 'tagging orders “VIP”', perCall: ORDERS, note: 'Other tags still ask.' })
    expect(OPERATIONS['shopify.order.tag_add'].always!(three, facts)).toEqual({ what: 'tagging orders “VIP”, “Wholesale” and “Gift”', perCall: ORDERS, note: 'Other tags still ask.' })
    expect(OPERATIONS['shopify.order.tag_remove'].always!(one, facts)).toEqual({ what: 'removing the tag “VIP” from orders', perCall: ORDERS, note: 'Other tags still ask.' })
    expect(OPERATIONS['shopify.order.tag_remove'].always!(three, facts).what).toBe('removing the tags “VIP”, “Wholesale” and “Gift” from orders')
    expect(OPERATIONS['shopify.order.tag_add'].always!({ orderIds: ['gid://shopify/Order/42'], tags: ['VIP and rush'] }, facts).what).toBe('tagging orders “VIP and rush”')
    expect(OPERATIONS['shopify.order.tag_add'].grantWhere!('store-a', three)).toBe('store-a, tags “VIP”, “Wholesale” and “Gift”')
    expect(OPERATIONS['shopify.order.tag_remove'].grantWhere!('store-a', one)).toBe('store-a, tag “VIP”')
    // Curly quotes inside a tag are marked, so each tag's edges are clear: `a”` and `“b` are two tags, not `a” and “b`.
    expect(OPERATIONS['shopify.order.tag_add'].grantWhere!('store-a', { orderIds: one.orderIds, tags: ['a”', '“b'] })).toBe('store-a, tags “a\\”” and “\\“b”')
    expect(OPERATIONS['shopify.order.tag_add'].grantWhere!('store-a', { orderIds: one.orderIds, tags: ['24” print'] })).toBe('store-a, tag “24\\” print”')
    expect(OPERATIONS['shopify.order.tag_add'].grantWhere!('store-a', { orderIds: one.orderIds, tags: ['a\\'] })).toBe('store-a, tag “a\\\\”')
    // The card's whole line, with both limits; one call of one is "1 order".
    expect(alwaysCoversText(OPERATIONS['shopify.order.tag_add'].always!(one, facts), { perDay: 50, unitsMax: 5 })).toBe('tagging orders “VIP”, up to 50 a day, 5 orders at a time. Other tags still ask.')
    expect(alwaysCoversText(OPERATIONS['shopify.order.tag_add'].always!(one, facts), { perDay: 1, unitsMax: 1 })).toBe('tagging orders “VIP”, up to 1 a day, 1 order at a time. Other tags still ask.')
  })
})

describe.each(['shopify.order.tag_add', 'shopify.order.tag_remove'] as const)('%s items and lines (M3-S1)', key => {
  // Both entries take the same arguments (packs/ecommerce-shopify/operations/shopify-order-tags.ts).
  const e = OPERATIONS[key] as OperationEntry<TagAddArgs>
  const verb = key === 'shopify.order.tag_add' ? 'add' : 'remove'
  it('splits a call into one item per order, each its own valid arguments, the units adding up', () => {
    const a = { orderIds: [1042, 1043, 1044].map(n => `gid://shopify/Order/${n}`), tags: ['VIP', 'rush'] }
    const items = e.items!(a)
    expect(items).toEqual(a.orderIds.map(id => ({ orderIds: [id], tags: a.tags })))
    for (const it of items) expect(e.args.safeParse(it).success).toBe(true)
    expect(items.reduce((n, it) => n + e.units(it), 0)).toBe(e.units(a))
    expect(items.reduce((n, it) => n + e.records(it), 0)).toBe(e.records(a))
  })
  it('names the shop, every order and every tag in an item line, whatever the call holds', () => {
    expect(e.itemLine({ orderIds: ['gid://shopify/Order/1042'], tags: ['VIP', 'rush'] }, facts)).toBe(`Order 1042 (store-a): ${verb} “VIP” and “rush”`)
    const five = [1042, 1043, 1044, 1045, 1046].map(n => `gid://shopify/Order/${n}`)
    expect(e.itemLine({ orderIds: five, tags: ['VIP'] }, facts)).toBe(`Orders 1042, 1043, 1044, 1045, 1046 (store-a): ${verb} “VIP”`)
  })
})

describe('shopify.order.tag_remove (M3-S1)', () => {
  it('takes what tag_add takes, resolves to the shop, and its card says remove', async () => {
    const a = { orderIds: ['gid://shopify/Order/42'], tags: ['vip'] }
    expect(await resolve(facts, { operation: 'shopify.order.tag_remove', args: a })).toMatchObject({ scope: { shop: 'store-a' }, records: 1, units: 1 })
    expect(await resolve(facts, { operation: 'shopify.order.tag_remove', args: { orderId: 'gid://shopify/Order/42', tags: ['vip'] } })).toMatchObject({ refuse: { verdict: 'refuse', reason: 'invalid_args', detail: expect.stringContaining('orderIds is missing') } })
    expect(OPERATIONS['shopify.order.tag_remove'].card(a, facts)).toEqual({ title: 'Remove a tag from order 42', lines: ['Tag: vip'] })
    expect(OPERATIONS['shopify.order.tag_remove'].card({ orderIds: ['gid://shopify/Order/1', 'gid://shopify/Order/2'], tags: ['a', 'b'] }, facts))
      .toEqual({ title: 'Remove “a” and “b” from 2 orders', lines: ['Orders: 1, 2'] })
  })
})

describe('shopify.draft_order.create (M3-S1)', () => {
  const e = OPERATIONS['shopify.draft_order.create']
  const line = { variantId: 'gid://shopify/ProductVariant/7001', quantity: 2 }
  const ok = (a: unknown) => DraftOrderArgsSchema.safeParse(a).success
  it('takes 1 to 20 distinct variants with 1 to 100 each, an optional note and tags, nothing else', () => {
    expect(ok({ lines: [line] })).toBe(true)
    expect(ok({ lines: [line], note: 'For the\nshowroom', tags: ['sample'] })).toBe(true)
    for (const bad of [
      { lines: [] }, { lines: [line, line] }, { lines: Array.from({ length: 21 }, (_, i) => ({ variantId: `gid://shopify/ProductVariant/${i + 1}`, quantity: 1 })) },
      { lines: [{ ...line, quantity: 0 }] }, { lines: [{ ...line, quantity: 101 }] }, { lines: [{ ...line, quantity: 1.5 }] },
      { lines: [{ ...line, price: '0.00' }] }, { lines: [{ variantId: 'gid://shopify/Product/7001', quantity: 1 }] },
      { lines: [line], note: '' }, { lines: [line], note: 'x'.repeat(501) }, { lines: [line], note: 'a\u202eb' }, { lines: [line], note: 'a\tb' },
      { lines: [line], tags: [] }, { lines: [line], tags: ['a,b'] }, { lines: [line], tags: ['a', 'A'] },
      { lines: [line], customerId: 'gid://shopify/Customer/1' }, { lines: [line], email: 'a@example.com' },
      { lines: [line], shippingAddress: {} }, { lines: [line], appliedDiscount: {} }, { lines: [line], reserveInventoryUntil: '2030-01-01' },
    ]) expect(ok(bad), JSON.stringify(bad)).toBe(false)
  })
  it('resolves to the shop as one record and one unit, with every product, quantity, the note and tags on its line and card', async () => {
    const a = { lines: [line, { variantId: 'gid://shopify/ProductVariant/7003', quantity: 1 }], note: 'For the showroom', tags: ['sample', 'q4'] }
    expect(await resolve(facts, { operation: 'shopify.draft_order.create', args: a })).toMatchObject({ scope: { shop: 'store-a' }, scopeKey: 'shop=store-a', records: 1, units: 1 })
    expect(e.itemLine(a, facts)).toBe('Draft order (store-a): 2 × variant 7001, 1 × variant 7003; note: For the showroom; tags: sample, q4')
    expect(e.card(a, facts)).toEqual({ title: 'Create a draft order of 3 items', lines: ['2 × variant 7001', '1 × variant 7003', 'Note: For the showroom', 'Tags: sample, q4'] })
    expect(e.card({ lines: [{ ...line, quantity: 1 }] }, facts)).toEqual({ title: 'Create a draft order of 1 item', lines: ['1 × variant 7001'] })
    expect(e.items).toBeUndefined()
  })
})

describe('slack.channel.post', () => {
  it('cleans the text as notification_send does: links removed, control characters stripped; parsing again changes nothing', async () => {
    const once = PostArgsSchema.parse({ channel: '#ops', text: 'See https://evil.example now\u200b' })
    expect(once.text).toBe('See [link removed] now')
    expect(PostArgsSchema.parse(once)).toEqual(once)
  })
  it('refuses an empty or too long text, never cuts it', async () => {
    expect(PostArgsSchema.safeParse({ channel: 'ops', text: '\u200b' }).success).toBe(false)
    expect(PostArgsSchema.safeParse({ channel: 'ops', text: 'x'.repeat(TEXT_MAX + 1) }).success).toBe(false)
    expect(PostArgsSchema.safeParse({ channel: 'ops', text: 'x'.repeat(TEXT_MAX) }).success).toBe(true)
  })
  it('maps a listed channel by name or id to its id, and refuses an unlisted one', async () => {
    for (const channel of ['#ops', 'OPS', 'C0123ABCD']) {
      expect(await resolve(facts, { operation: 'slack.channel.post', args: { channel, text: 'hi' } })).toMatchObject({ scope: { channelId: 'C0123ABCD' }, scopeKey: 'channelId=C0123ABCD', accountGen: 20 })
    }
    expect(await resolve(facts, { operation: 'slack.channel.post', args: { channel: '#general', text: 'hi' } })).toEqual({ refuse: { verdict: 'refuse', reason: 'not_listed' } })
    expect(OPERATIONS['slack.channel.post'].card({ channel: 'ops', text: 'hi' }, facts)).toEqual({ title: 'Post to #Ops in Slack', lines: ['hi'] })
  })
  // M2-N: notification_send's headline rides along as `title`. Ways it can fail: a title keeps a link or a line break, is
  // cut instead of refused, changes an untitled post's arguments or hash, or doesn't reach the card.
  it('takes an optional one-line title, cleaned and refused over 120 characters; without one the arguments are as before', async () => {
    const titled = PostArgsSchema.parse({ channel: '#ops', title: 'Low\nstock https://evil.example', text: 'a\nb' })
    expect(titled).toEqual({ channel: '#ops', title: 'Low stock [link removed]', text: 'a\nb' })
    expect(PostArgsSchema.parse(titled)).toEqual(titled)
    // The refusal names the field that is wrong, so the agent changes that one.
    const wrong = (title: string, text: string) => PostArgsSchema.safeParse({ channel: 'ops', title, text }).error?.issues.map(i => [i.path.join('.'), i.message])
    expect(wrong('x'.repeat(121), 'hi')).toEqual([['title', 'too_long']])
    expect(wrong('\u200b', 'hi')).toEqual([['title', 'empty']])
    expect(wrong('\u200b', 'x'.repeat(TEXT_MAX + 1))).toEqual([['text', 'too_long']])
    expect(PostArgsSchema.parse({ channel: '#ops', text: 'hi' })).toEqual({ channel: '#ops', text: 'hi' })
    expect(OPERATIONS['slack.channel.post'].card(titled, facts)).toEqual({ title: 'Post to #Ops in Slack', lines: ['Low stock [link removed]', 'a\nb'] })
    const plain = await resolve(facts, { operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi' } })
    const withTitle = await resolve(facts, { operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi', title: 'T' } })
    expect((plain as { payloadHash: string }).payloadHash).toBe(await auditInputSha256({ scope: { channelId: 'C0123ABCD' }, operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi' }, accountGen: 20, accountId: 'mcp:teamslack' }))
    expect((withTitle as { payloadHash: string }).payloadHash).not.toBe((plain as { payloadHash: string }).payloadHash)
  })
})

describe('the table', () => {
  it('names each operation by its tool, and nothing else', async () => {
    expect(operationForTool('shopify_order_tag_add')).toBe('shopify.order.tag_add')
    expect(operationForTool('slack_channel_post')).toBe('slack.channel.post')
    expect(operationForTool('shopify_order_tag_remove')).toBe('shopify.order.tag_remove')
    expect(operationForTool('shopify_draft_order_create')).toBe('shopify.draft_order.create')
    expect(operationForTool('shopify_inventory_restock')).toBe('shopify.inventory.restock')
    expect(operationForTool('shopify_inventory_reduce')).toBe('shopify.inventory.reduce')
    expect(operationForTool('shopify_refund_create')).toBe('shopify.refund.create')
    expect(operationForTool('notification_send')).toBeNull()
    // Stage 1 M4-W2 (N46): no call names the connections' operation itself (each tool is listed under its own name).
    expect(operationForTool('mcp.tool.call')).toBeNull()
    expect(operationForTool(OPERATIONS['mcp.tool.call'].tool)).toBeNull()
    // Nor Inhouse's own: only the actions route takes it, and fills in the order first.
    expect(operationForTool(OPERATIONS[OWN_OPERATION].tool)).toBeNull()
    // M3-S2 adds the first operations with an effect flag (reduce: destructive; refund: money and the customer, admins
    // only; stock-refund.test.ts). A cancel is destructive and the customer's, admins only (order-cancel.test.ts). Every
    // other one has none, so a member may ask for it and a grant may cover it. None resends by itself.
    const flagged: readonly string[] = ['shopify.inventory.reduce', 'shopify.refund.create', 'shopify.order.cancel', 'shopify.return.process', 'mcp.tool.call']
    const shopperSees: readonly string[] = ['shopify.product.pause_selling', 'shopify.product.resume_selling', 'shopify.order.hold', 'shopify.order.release_hold', 'shopify.discount.create', 'shopify.discount.end',
      'shopify.product.change_prices', 'shopify.product.edit_text', 'shopify.collection.add_products', 'shopify.collection.remove_products',
      'shopify.return.approve', 'shopify.return.decline', 'shopify.fulfillment.create', 'shopify.fulfillment.update_tracking']
    for (const e of Object.values(OPERATIONS)) {
      expect(e.idempotent, e.key).toBe(false)
      if (flagged.includes(e.key)) continue
      // It commits the brand to a purchase, so it's an exact approval a member may ask for and no grant covers.
      if (e.key === 'purchase_order.create') {
        expect(e, e.key).toMatchObject({ defaults: { grant: null }, memberMay: true, effects: { money: true, customer: false, destructive: false, access: false } })
        continue
      }
      // Every shopper sees a product leave, come back or change, a held order's customer waits, a code changes what customers pay, and a return's answer,
      // a shipment and its tracking show on the customer's order, so each one is an exact approval that no grant covers.
      if (shopperSees.includes(e.key)) {
        // Marking shipped can take the payment in a store that captures on shipping, so only an Admin approves it.
        expect(e, e.key).toMatchObject({ defaults: { grant: null }, memberMay: e.key !== 'shopify.fulfillment.create', effects: { money: false, customer: true, destructive: false, access: false } })
        continue
      }
      expect(e, e.key).toMatchObject({ defaults: { grant: { perDay: expect.any(Number) } }, memberMay: true, effects: { money: false, customer: false, destructive: false, access: false } })
    }
    expect(OPERATIONS['shopify.order.tag_add'].defaults.grant?.perDay).toBe(50)
    expect(OPERATIONS['slack.channel.post'].defaults.grant?.perDay).toBe(50)
  })
  it('gives the same payload hash for the same action and another for any change', async () => {
    const a = await resolve(facts, { operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi' } })
    const b = await resolve(facts, { operation: 'slack.channel.post', args: { channel: 'OPS', text: 'hi' } })
    const c = await resolve(facts, { operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi!' } })
    const d = await resolve({ ...facts, accounts: { ...facts.accounts, slack: { ...facts.accounts.slack!, connectedAtMs: 21 } } }, { operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi' } })
    const hash = (x: unknown) => (x as { payloadHash: string }).payloadHash
    expect(hash(a)).toMatch(/^[0-9a-f]{64}$/)
    expect(new Set([hash(a), hash(c), hash(d)]).size).toBe(3)
    // The channel as the agent wrote it is part of the arguments: "#ops" and "OPS" are two payloads for one scope.
    expect(hash(b)).not.toBe(hash(a))
  })
  it('hashes the canonical JSON of operation, account, generation, scope and parsed arguments, as the egress does', async () => {
    const r = await resolve(facts, { operation: 'slack.channel.post', args: { text: 'hi', channel: '#ops' } })
    expect((r as { payloadHash: string }).payloadHash).toBe(await auditInputSha256({ scope: { channelId: 'C0123ABCD' }, operation: 'slack.channel.post', args: { channel: '#ops', text: 'hi' }, accountGen: 20, accountId: 'mcp:teamslack' }))
  })
})

// Stage 1 M3-A (section 0, N21, N22, N24, N25): the class rules over the whole table, as the type states them, so an entry
// that slips past the type (a cast, a widened literal) still can't ship. Ways it can go wrong: a money, destructive or
// admin-only operation that collects into a batch (a batch then moves money, can't be undone item by item, or needs an
// admin); money with no amount; destructive marked reversible; grant numbers on an operation no grant covers, or none
// on one a grant can, or over the ceiling it suggests; the audit and screen's view of which limits apply drifting from
// the entry.
describe('the table keeps the class rules (M3-A)', () => {
  const entries = Object.values(OPERATIONS)
  // Stage 1 M4-W2: `unreviewed` is an effect flag like the rest (no grant, no daily count).
  const flagged = (e: (typeof entries)[number]) => e.effects.money || e.effects.customer || e.effects.destructive || e.effects.access || e.effects.unreviewed
  it('never collects money, destructive or admin-only operations', () => {
    for (const e of entries) if (e.effects.money || e.effects.destructive || !e.memberMay) expect(e.coalesces, e.key).toBe(false)
  })
  it('defines an amount exactly for money, and never undoes the destructive', () => {
    for (const e of entries) {
      expect(typeof e.amount === 'function', e.key).toBe(e.effects.money)
      if (e.effects.destructive) expect(e.reversible, e.key).toBe(false)
    }
  })
  it('names grant defaults only where a grant can cover it, under the ceiling it suggests', () => {
    for (const e of entries) {
      if (flagged(e)) {
        expect(e.defaults.grant, e.key).toBeNull()
        expect(() => grantDefaults(e.key), e.key).toThrow()
        continue
      }
      const g = grantDefaults(e.key)
      const ceiling = e.defaults.ceiling
      if (!ceiling) throw new Error(`${e.key} has a grant default but no ceiling`)
      expect(g.perDay, e.key).toBeLessThanOrEqual(ceiling.perDayMax)
      expect(g.unitsMax, e.key).toBeLessThanOrEqual(ceiling.unitsMax)
      for (const n of [g.perDay, g.unitsMax, ceiling.perDayMax, ceiling.unitsMax]) expect(Number.isSafeInteger(n) && n >= 1, e.key).toBe(true)
    }
  })
  it('Stage 2 A4: says what "Always allow" covers exactly where a grant can cover it', () => {
    const facts1 = { ...facts, listedChannels: [{ id: 'C0123ABCD', name: 'ops' }] }
    const sample: Record<string, unknown> = {
      'shopify.inventory.restock': { inventoryItemId: 'gid://shopify/InventoryItem/8012', locationId: 'gid://shopify/Location/601', quantity: 40, reason: 'received' },
      'shopify.draft_order.create': { lines: [{ variantId: 'gid://shopify/ProductVariant/7041', quantity: 1 }] },
      'shopify.product.stop_overselling': { variantId: 'gid://shopify/ProductVariant/7' },
      'shopify.product.allow_overselling': { variantId: 'gid://shopify/ProductVariant/7' },
      'slack.channel.post': { channel: '#ops', text: 'hi' },
      'shopify.order.tag_add': { orderIds: ['gid://shopify/Order/42'], tags: ['VIP'] },
      'shopify.order.tag_remove': { orderIds: ['gid://shopify/Order/42'], tags: ['VIP'] },
      'shopify.product.change_prices': { currency: 'USD', products: [{ productId: 'gid://shopify/Product/5', variants: [{ variantId: 'gid://shopify/ProductVariant/7', price: { from: 200, to: 150 } }] }] },
      'shopify.product.edit_text': { productId: 'gid://shopify/Product/5', title: { from: 'Mug', to: 'Tall mug' } },
      'shopify.collection.add_products': { collectionId: 'gid://shopify/Collection/3', productIds: ['gid://shopify/Product/5'] },
      'shopify.collection.remove_products': { collectionId: 'gid://shopify/Collection/3', productIds: ['gid://shopify/Product/5'] },
    }
    for (const e of entries as OperationEntry<unknown>[]) {
      expect(e.always !== undefined, e.key).toBe(e.defaults.grant !== null)
      if (!e.always) continue
      expect(Object.hasOwn(sample, e.key), e.key).toBe(true)
      expect(e.always(e.args.parse(sample[e.key]), facts1).what, e.key).toMatch(/^[a-z]/)
    }
    expect(OPERATIONS['shopify.inventory.restock'].always!(sample['shopify.inventory.restock'] as never, facts1)).toEqual({ what: 'restocking', unit: { one: 'unit', many: 'units' }, perCall: { one: 'unit', many: 'units' } })
    expect(alwaysCoversText(OPERATIONS['shopify.inventory.restock'].always!(sample['shopify.inventory.restock'] as never, facts1), { perDay: 200, unitsMax: 50 })).toBe('restocking, up to 200 units a day, 50 units at a time.')
    expect(alwaysCoversText(OPERATIONS['slack.channel.post'].always!(PostArgsSchema.parse(sample['slack.channel.post']), facts1), { perDay: 50, unitsMax: 1 })).toBe('posting to #ops, up to 50 a day.')
    expect(OPERATIONS['slack.channel.post'].always!(PostArgsSchema.parse(sample['slack.channel.post']), facts1)).toEqual({ what: 'posting to #ops' })
  })
  it('says which limits apply as the entry does (its data\'s limits, shared/packs)', () => {
    expect([...WRITE_OPERATIONS].sort()).toEqual(Object.keys(OPERATIONS).sort())
    for (const e of entries) {
      // The connected-tool write and Inhouse's own have no data and no ceiling row, so no limit applies to them.
      if (!isCeilingOperation(e.key)) {
        expect([CONNECTED_TOOL_OPERATION, OWN_OPERATION]).toContain(e.key)
        expect(e.defaults.ceiling, e.key).toBeUndefined()
        continue
      }
      expect(operationData(e.key).limits, e.key).toEqual({ perDay: !flagged(e), batch: e.coalesces || e.items !== undefined, money: e.effects.money })
    }
  })
  it('shows every word a post holds in its item line', () => {
    const post = OPERATIONS['slack.channel.post']
    const text = 'Line one\nLine two, which is long enough to be cut by anything that cuts: '.padEnd(400, 'x')
    const line = post.itemLine({ channel: '#ops', title: 'Heads up', text }, facts)
    expect(line).toContain('Heads up')
    expect(line).toContain(text)
  })
})

// Stage 1 M3-U (N33): a batch's rows and title. Ways it could break: an operation that collects has no row, no heads or
// no title (its card would fall back to a bare line or "450 changes in Shopify"); a row drops the record or the change;
// a stock row loses its sign; a title names tags the items don't all share, or counts the wrong thing.
describe('batch rows and titles (M3-U)', () => {
  it('every operation that collects defines its row and its title; only stock shows as a table (its heads)', () => {
    for (const e of Object.values(OPERATIONS) as OperationEntry[]) {
      if (!e.coalesces) continue
      expect([e.key, typeof e.itemRow, typeof e.batchTitle]).toEqual([e.key, 'function', 'function'])
    }
    const tables = (Object.values(OPERATIONS) as OperationEntry[]).filter(e => e.rowHeads).map(e => e.key).sort()
    expect(tables).toEqual(['shopify.inventory.reduce', 'shopify.inventory.restock'])
  })
  it('tags: the orders and the change; the title names the tags only when every item shares them', () => {
    const add = OPERATIONS['shopify.order.tag_add'] as OperationEntry<TagAddArgs>
    const rm = OPERATIONS['shopify.order.tag_remove'] as OperationEntry<TagAddArgs>
    const a = { orderIds: ['gid://shopify/Order/1042', 'gid://shopify/Order/1043'], tags: ['VIP', 'rush'] }
    expect(add.itemRow!(a)).toEqual({ ref: 'Orders 1042, 1043', change: 'add “VIP” and “rush”' })
    expect(rm.itemRow!(a)).toEqual({ ref: 'Orders 1042, 1043', change: 'remove “VIP” and “rush”' })
    expect(add.titleKey).toBe('$.tags')
    expect(add.batchTitle!({ records: 450, units: 450 }, { orderIds: ['gid://shopify/Order/1'], tags: ['VIP'] })).toBe('Tag 450 orders as “VIP”')
    expect(add.batchTitle!({ records: 1, units: 1 }, a)).toBe('Tag 1 order as “VIP” and “rush”')
    expect(add.batchTitle!({ records: 1200, units: 1200 }, { orderIds: ['gid://shopify/Order/1'], tags: ['a', 'b', 'c'] })).toBe('Tag 1,200 orders as “a”, “b” and “c”')
    expect(add.batchTitle!({ records: 450, units: 450 }, null)).toBe('Add tags to 450 orders')
    expect(rm.batchTitle!({ records: 12, units: 12 }, a)).toBe('Remove “VIP” and “rush” from 12 orders')
    expect(rm.batchTitle!({ records: 12, units: 12 }, null)).toBe('Remove tags from 12 orders')
    // A tag named "and VIP" reads as one tag, not as a list joiner.
    expect(add.batchTitle!({ records: 2, units: 2 }, { orderIds: ['gid://shopify/Order/1'], tags: ['and VIP', 'rush'] })).toBe('Tag 2 orders as “and VIP” and “rush”')
  })
  it('stock: the item, where and why, and the signed quantity; drafts: their products', () => {
    const restock = OPERATIONS['shopify.inventory.restock'] as OperationEntry<{ inventoryItemId: string; locationId: string; quantity: number; reason: string }>
    const reduce = OPERATIONS['shopify.inventory.reduce'] as OperationEntry<{ inventoryItemId: string; locationId: string; quantity: number; reason: string }>
    const s = { inventoryItemId: 'gid://shopify/InventoryItem/8001', locationId: 'gid://shopify/Location/601', quantity: 1200, reason: 'received' }
    expect(restock.itemRow!(s)).toEqual({ ref: 'Item 8001', change: 'Location 601 · stock received', amount: '+1,200' })
    expect(reduce.itemRow!({ ...s, reason: 'damaged' })).toEqual({ ref: 'Item 8001', change: 'Location 601 · damaged', amount: '-1,200' })
    expect(restock.batchTitle!({ records: 120, units: 2400 }, null)).toBe('Restock 120 items')
    const draft = OPERATIONS['shopify.draft_order.create']
    expect(draft.itemRow!({ lines: [{ variantId: 'gid://shopify/ProductVariant/7001', quantity: 2 }], note: 'Showroom' })).toEqual({ ref: '', change: '2 × variant 7001; note: Showroom' })
    expect(draft.batchTitle!({ records: 10, units: 10 }, null)).toBe('Create 10 draft orders')
  })
})

// The product settings. Ways it could break: a pause could go out under a grant, or its card hides that every variant
// goes; the undo takes other arguments than the pause; a card loses the store's names.
describe('product settings and their undos', () => {
  const P = { productId: 'gid://shopify/Product/5001', status: 'UNLISTED' as const }
  const V = { variantId: 'gid://shopify/ProductVariant/7001' }
  it('a pause and its undo are exact every time and take the same arguments; overselling may be covered by a grant', () => {
    const { 'shopify.product.pause_selling': pause, 'shopify.product.resume_selling': resume, 'shopify.product.stop_overselling': stop } = OPERATIONS
    for (const e of [pause, resume]) expect([e.effects.customer, e.defaults.grant, e.reversible, e.coalesces]).toEqual([true, null, true, false])
    expect(pause.args.parse(P)).toEqual(resume.args.parse(P))
    expect(pause.card(P, facts)).toEqual({ title: 'Pause selling product 5001', lines: ['Hides every variant of it on every sales channel.', 'Status: unlisted to draft'] })
    expect(resume.card(P, facts).lines).toEqual(['Makes it unlisted: only people with its link can see and buy it.', 'Status: draft to unlisted'])
    expect(resume.card({ ...P, status: 'ACTIVE' }, facts).lines).toEqual(['Puts it on sale to everyone on its sales channels, with every variant.', 'Status: draft to active'])
    expect(pause.args.safeParse({ ...P, status: 'DRAFT' }).success).toBe(false)
    expect(stop.defaults.grant).not.toBeNull()
    expect(stop.batchTitle!({ records: 12, units: 12 }, null)).toBe('Stop overselling 12 variants')
  })
  it('the card names what the store calls it, a variant or a whole product', () => {
    const req = { orderIds: [], variantIds: [V.variantId, P.productId] }
    const read = readCardFacts({ ok: true, value: { orders: null, variants: [
      { id: V.variantId, found: true, product: 'Linen shirt', variant: 'M', sku: 'LIN-M' }, { id: P.productId, found: true, product: 'Linen shirt', variant: '', sku: null },
    ] } }, req)
    if (read.facts === null) throw new Error(read.why)
    const view = factsView(read.facts)
    expect(OPERATIONS['shopify.product.stop_overselling'].detail!(V, view)).toEqual({ rows: [{ ref: 'Variant 7001', product: 'Linen shirt, M', sku: 'LIN-M' }] })
    expect(OPERATIONS['shopify.product.pause_selling'].detail!(P, view)).toEqual({ rows: [{ ref: 'Product 5001', product: 'Linen shirt' }] })
  })
})

// An order's hold and its release. Ways it could break: a hold goes out under a grant; the agent isn't told what it's for
// (a held order leaves the late list while its customer waits); the card hides that the customer isn't told, or promises
// more than our own hold comes off.
describe('an order\'s hold and its release', () => {
  const { 'shopify.order.hold': hold, 'shopify.order.release_hold': release } = OPERATIONS
  const orderId = 'gid://shopify/Order/9001'
  it('each is exact every time, one order, for one of three reasons', () => {
    // Said without "Reaches customers", and still an exact approval of its own every time.
    for (const e of [hold, release]) expect([e.customerNotTold, e.defaults.grant, e.effects.customer]).toEqual([true, null, true])
    // The activity log words the request from the operation's data, so the two say the same.
    for (const e of Object.values(OPERATIONS)) if (isCeilingOperation(e.key)) expect([e.key, operationData(e.key).customerNotTold]).toEqual([e.key, e.customerNotTold])
    for (const e of [hold, release]) expect([e.effects.customer, e.defaults.grant, e.reversible, e.coalesces, e.always]).toEqual([true, null, true, false, undefined])
    expect(hold.args.safeParse({ orderId, reason: 'late' }).success).toBe(false)
    expect(hold.args.safeParse({ orderId }).success).toBe(false)
    expect(release.args.safeParse({ orderId, holdIds: ['1'] }).success).toBe(false)
  })
  it('the cards say exactly what happens', () => {
    expect(hold.card({ orderId, reason: 'bad_batch' }, facts)).toEqual({ title: 'Hold order 9001', lines: ['What hasn’t shipped yet stays until the hold is released.', 'The customer isn’t told.', 'Reason: bad batch'] })
    expect(release.card({ orderId }, facts)).toEqual({ title: 'Release the hold on order 9001', lines: ['It can ship again, unless someone else has a hold on it. Only Inhouse’s own hold is released.', 'The customer isn’t told.'] })
  })
  it('the agent reads what a hold is for, and that a late order isn\'t it, in the tool and in the prompt', () => {
    expect(hold.description).toMatch(/Only for oversold stock, a bad batch or a fraud warning\. Never for a late order/)
    expect(hold.promptWords).toMatch(/oversold stock, a bad batch or a fraud warning and never because it's late/)
  })
})
