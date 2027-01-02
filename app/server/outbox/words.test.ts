// The outbox's refusal words (S-46): a failed field is named with the rule it broke, and nothing the model typed is echoed back.
import { fc, it as prop } from '@fast-check/vitest'
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import { PurchaseOrderArgsSchema, PurchaseOrderInputSchema } from './operations/purchase-order-create.ts'
import { OPERATIONS } from './operations/index.ts'
import { DraftOrderArgsSchema } from '../packs/ecommerce-shopify/operations/shopify-draft-order-create.ts'
import { OrderTagsArgsSchema } from '../packs/ecommerce-shopify/operations/shopify-order-tags.ts'
import { RefundArgsSchema } from '../packs/ecommerce-shopify/operations/shopify-refund-create.ts'
import { ACTION_WORDS } from '../egress/action-words.ts'
import { fixStepsTool, InputSchema as FixStepsSchema } from '../egress/fix-steps.ts'
import { failedJson, outcomeOf } from './hub-call.ts'
import { RECORD_FIELDS } from './invalid-args-words.ts'
import { FAILED_TEXT, failedForAgent, failedText, invalidArgsText, LAPSE_TEXT, LIMIT_RAISED_TEXT, orderNamesOf, partialText, REFUSAL_TEXT, sentText, SWITCH_WITHDRAWN_TEXT, WITHDRAWN_TEXT } from './words.ts'

const Schema = z.strictObject({
  orderIds: z.array(z.string().min(1)).min(1).max(100),
  tag: z.string().min(1).max(40),
  mode: z.enum(['add', 'remove']),
  amount: z.strictObject({ minor: z.int().min(1).max(5000) }),
  lines: z.array(z.strictObject({ quantity: z.int().min(1) })),
})
const good = { orderIds: ['a'], tag: 't', mode: 'add', amount: { minor: 5 }, lines: [{ quantity: 1 }] }
const words = (v: unknown) => {
  const r = Schema.safeParse(v)
  if (r.success) throw new Error('expected a failure')
  return invalidArgsText(r.error.issues)
}

describe('invalidArgsText', () => {
  it('names the field and the rule it broke', () => {
    expect(words({ ...good, orderIds: [] })).toBe('The details of that action aren’t valid (orderIds needs at least one item), so nothing was asked or sent. Fix it and propose the action again.')
    expect(words({ ...good, tag: 'x'.repeat(41) })).toContain('(tag must be at most 40 characters)')
    expect(words({ ...good, tag: '' })).toContain('(tag can’t be empty)')
    expect(words({ ...good, orderIds: Array.from({ length: 101 }, () => 'a') })).toContain('(orderIds must have at most 100 items)')
    expect(words({ ...good, amount: { minor: 9999 } })).toContain('(amount.minor must be at most 5000)')
    expect(words({ ...good, mode: 'x' })).toContain('(mode must be one of: add, remove)')
    expect(words({ ...good, tag: 4 })).toContain('(tag is missing or isn’t text)')
    expect(words({ ...good, lines: [{ quantity: 1 }, { quantity: 0 }] })).toContain('(lines[1].quantity must be at least 1)')
    expect(invalidArgsText([{ code: 'custom', path: ['tags'], message: 'Each tag once' }])).toContain('(tags isn’t valid: each tag once)')
    expect(invalidArgsText([{ code: 'custom', path: ['arguments'], message: 'over_bytes' }])).toContain('(arguments is over 256 KB, the most a connected tool call may carry)')
    expect(words({ ...good, extra: 1 })).toContain('(the whole request has a field this action doesn’t take)')
  })

  it('names at most three fields, then counts the rest', () => {
    const text = words({ orderIds: [], tag: '', mode: 'x', amount: 1, lines: 2 })
    expect(text).toContain('; and 2 more)')
    expect(text.endsWith('Fix them and propose the action again.')).toBe(true)
  })

  prop.prop([fc.string({ minLength: 1, maxLength: 20 }).map(s => `zq${s}`)])('never echoes a field name or a value the model made up', (made) => {
    const text = words({ ...good, [`k_${made}`]: made, tag: made.repeat(20) })
    expect(text).not.toContain(made)
  })

  it('has no em dash and no Oxford comma, and the fallback still says what to do', () => {
    for (const t of [words({ ...good, tag: '' }), REFUSAL_TEXT.invalid_args]) expect(t).not.toMatch(/—|,[^,.]+, (?:and|or) /)
    expect(REFUSAL_TEXT.invalid_args).toBe('Some details of that action aren’t valid, so nothing was asked or sent. Check each one against the action’s description and propose it again.')
  })
})

describe('invalidArgsText never echoes the model\u2019s own words', () => {
  it('stops naming fields at a record: every name under one is the model\u2019s', () => {
    const inCall = z.strictObject({ arguments: z.record(z.string(), z.array(z.strictObject({ n: z.int() }))) }).safeParse({ arguments: { madeUpKey: [{ n: 'x' }] } })
    expect(invalidArgsText(inCall.error!.issues)).toContain('(arguments.(a field)[0].(a field) is missing or isn’t a number)')
    expect(invalidArgsText([{ code: 'custom', path: ['steps', 0, 'args', 'madeUpKey'], message: 'x' }])).toContain('(steps[0].args.(a field) isn’t valid)')
  })

  it('never prints a custom message it doesn\u2019t list, even one worded like a rule', () => {
    const built = z.string().superRefine((v, ctx) => ctx.addIssue({ code: 'custom', message: `The name ${v} is taken` }))
    const read = z.strictObject({ name: built }).safeParse({ name: 'madeup' })
    expect(invalidArgsText(read.error!.issues)).toContain('(name isn’t valid)')
    expect(invalidArgsText([{ code: 'custom', path: ['name'], message: 'constructor' }])).toContain('(name isn’t valid)')
  })

  it('lists every record field of the schemas whose failures it words', () => {
    const found = new Set<string>()
    const walk = (node: unknown, name: string) => {
      if (typeof node !== 'object' || node === null) return
      const o = node as Record<string, unknown>
      if (typeof o.additionalProperties === 'object') return void found.add(name)
      for (const [key, child] of Object.entries(o.properties ?? {})) walk(child, key)
      walk(o.items, name)
      for (const branch of [o.anyOf, o.oneOf, o.allOf]) if (Array.isArray(branch)) for (const b of branch) walk(b, name)
    }
    const schemas = [...Object.values(OPERATIONS).map(o => o.args), PurchaseOrderInputSchema]
    // Both sides: a preprocessed or transformed schema shows its fields on one side only.
    for (const s of schemas) for (const io of ['input', 'output'] as const) walk(z.toJSONSchema(s, { io, unrepresentable: 'any' }), '(root)')
    walk(fixStepsTool().inputSchema, '(root)')
    expect([...found].sort()).toEqual([...RECORD_FIELDS].sort())
  })

  it('words every sentence a schema can send, read from the schemas themselves', () => {
    const messages = new Set<string>()
    // A check or transform that is a function writes its messages inside its body, where they can't be read.
    const hidden = new Set<string>()
    const seen = new Set<unknown>()
    const walk = (node: unknown, from: string) => {
      if (typeof node !== 'object' || node === null || seen.has(node)) return
      seen.add(node)
      const def = (node as { _zod?: { def: Record<string, unknown> } })._zod?.def
      if (!def) return Object.values(node).forEach(child => walk(child, from))
      if (def.type === 'transform') hidden.add(from)
      if (def.check === 'custom') {
        if (typeof def.error === 'function') messages.add(String(def.error({} as never)))
        else hidden.add(from)
      }
      if (typeof def.getter === 'function') walk(def.getter(), from)
      Object.values(def).forEach(child => walk(child, from))
    }
    for (const [key, o] of Object.entries(OPERATIONS)) { seen.clear(); walk(o.args, key) }
    for (const [from, schema] of [['purchase order input', PurchaseOrderInputSchema], ['fix steps', FixStepsSchema]] as const) { seen.clear(); walk(schema, from) }
    const unworded = [...messages].filter(message => !/^[a-z_]+$/.test(message))
      .filter(message => invalidArgsText([{ code: 'custom', path: ['x'], message }]).includes('(x isn’t valid)'))
    // The one sentence the agent has only ever read as plain `isn’t valid`.
    expect(unworded).toEqual(['A location goes with a restock, and only then'])
    // Their messages are codes, pinned case by case below. A new one here needs its cases too.
    expect([...hidden].sort()).toEqual(['mcp.tool.call', 'slack.channel.post'])
  })

  it.each<[string, Record<string, unknown>]>([
    ['text is too long for Slack', { channel: 'c', text: 'x'.repeat(3001) }],
    ['text has nothing to post once it’s cleaned up', { channel: 'c', text: ' ' }],
    ['title has nothing to post once it’s cleaned up', { channel: 'c', text: 'x', title: ' ' }],
  ])('words a Slack post\u2019s code: %s', (said, args) => {
    const read = OPERATIONS['slack.channel.post'].args.safeParse(args)
    expect(invalidArgsText(read.error!.issues)).toContain(`(${said})`)
  })

  it('words a connected tool call\u2019s code', () => {
    const read = OPERATIONS['mcp.tool.call'].args.safeParse({ connection: 'mcp:a', tool: 't', arguments: { constructor: 1 } })
    expect(invalidArgsText(read.error!.issues)).toContain('(arguments uses a field name (__proto__, constructor or prototype) that can’t be passed on safely)')
  })

  const line = { lineItemId: 'gid://shopify/LineItem/1', quantity: 1 }
  const refund = { orderId: 'gid://shopify/Order/1', lines: [line], amount: { minor: 1, currency: 'USD' }, restock: false, notifyCustomer: false }
  const variant = 'gid://shopify/ProductVariant/1'
  const ordered = { variantId: variant, sku: null, title: 't', quantity: 1000, unitCost: Number.MAX_SAFE_INTEGER }
  const order = 'gid://shopify/Order/1'
  it.each<[string, z.ZodType, unknown]>([
    ['lines isn’t valid: each product once', PurchaseOrderInputSchema, { lines: [{ variant_id: variant, quantity: 1 }, { variant_id: variant, quantity: 1 }] }],
    ['the whole request isn’t valid: the total is too large', PurchaseOrderArgsSchema, { supplier: 's', currency: 'USD', expectedOn: '2026-01-01', lines: [ordered] }],
    ['tags[0] isn’t valid: no surrounding space', OrderTagsArgsSchema, { orderIds: [order], tags: [' a'] }],
    ['tags isn’t valid: each tag once', OrderTagsArgsSchema, { orderIds: [order], tags: ['a', 'A'] }],
    ['orderIds isn’t valid: each order once', OrderTagsArgsSchema, { orderIds: [order, order], tags: ['a'] }],
    ['lines isn’t valid: each variant once', DraftOrderArgsSchema, { lines: [{ variantId: variant, quantity: 1 }, { variantId: variant, quantity: 1 }] }],
    ['lines isn’t valid: each line once', RefundArgsSchema, { ...refund, lines: [line, line] }],
    ['amount.currency isn’t valid: not a currency', RefundArgsSchema, { ...refund, amount: { minor: 1, currency: 'ZZQ' } }],
    ['tracking.url isn’t valid: not a link', OPERATIONS['shopify.fulfillment.create'].args, { orderId: order, tracking: { number: 'TRK-1', url: 'https://[' } }],
    ['lines isn’t valid: refund at least one line or the shipping', RefundArgsSchema, { ...refund, lines: [] }],
    ['restock isn’t valid: nothing to restock', RefundArgsSchema, { ...refund, lines: [], shippingMinor: 1, restock: true, restockLocationId: 'gid://shopify/Location/1' }],
    ['restockLocationId isn’t valid', RefundArgsSchema, { ...refund, restockLocationId: 'gid://shopify/Location/1' }],
    ['lines isn’t valid: each line says restockAs with a restock, and only then', RefundArgsSchema, { ...refund, lines: [{ ...line, restockAs: 'return' }] }],
  ])('keeps a schema\u2019s own rule word for word: %s', (said, schema, args) => {
    const read = schema.safeParse(args)
    expect(invalidArgsText(read.error!.issues)).toContain(`(${said})`)
  })
})

describe('failedText', () => {
  it('names the missing Shopify permission and who adds it, and stays short for any other failure', () => {
    expect(failedText('{"missingScope":"write_products"}')).toBe('It didn’t go out. Shopify hasn’t given Inhouse the write_products permission. An Admin needs to add it to Inhouse’s write app in Shopify and approve it for the store.')
    expect(failedText('{"already":true}')).toBe('It didn’t go out. It was already set that way in Shopify.')
    expect(failedText('{"changed":true}')).toBe('It didn’t go out. Its current setting in Shopify isn’t the one this change starts from.')
    expect(failedText('{"already_held":true}')).toBe('It didn’t go out. The order was already on hold in Shopify.')
    expect(failedText('{"held_elsewhere":true}')).toBe('It didn’t go out. Another app or a person holds some or all of what’s left of this order in Shopify, and Inhouse has no hold on that. It can ship when their hold ends.')
    expect(failedForAgent('{"held_elsewhere":true}')).toContain('never that Inhouse holds all of it')
    expect(failedText('{"nothing_to_hold":true}')).toBe('It didn’t go out. The order has nothing left to ship: it already shipped or was cancelled.')
    expect(failedText('{"no_hold":true}')).toMatch(/Inhouse has no hold on this order/)
    expect(failedText('{"shipping_changed":true}')).toBe('It didn’t go out. What has shipped on this order in Shopify isn’t what this restock was approved for.')
    expect(failedText('{"stock_not_editable":true}')).toBe('It didn’t go out. Shopify doesn’t let apps change this item’s stock. It may be a bundle.')
    expect(failedForAgent('{"stock_not_editable":true}')).toContain('the items in it')
    expect(failedText(null)).toBe(FAILED_TEXT)
  })

  it('an order the write app can\u2019t reach: the card and the agent name the missing permission, and never say it doesn\u2019t exist', () => {
    const refused = outcomeOf({ value: { ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: order_out_of_reach' }, sent: 'no' } })
    if (refused.kind !== 'failed') throw new Error(refused.kind)
    expect(failedText(failedJson(refused))).toBe('It didn’t go out. Inhouse’s write app can’t find the order in Shopify. It doesn’t have the read_all_orders permission, so it only reaches orders from the last 60 days. For an older order, an Admin needs to add that permission to Inhouse’s write app in Shopify.')
    expect(failedForAgent(failedJson(refused))).toContain('don’t try again until they say the permission was added')
  })

  it.each([
    ['restock_part_fulfilled', 'It didn’t go out. Some of its items have shipped in Shopify and some haven’t, so it isn’t clear which to put back in stock.', 'without a restock'],
    ['restocked_by_return', 'It didn’t go out. A return on this order already put units of one of these items back in stock. Restocking the item with this refund may add them a second time.', 'without a restock'],
    ['returns_uncounted', 'It didn’t go out. Inhouse can’t read all of this order’s returns, so it can’t tell whether these units are back in stock already. Most likely, Inhouse’s write app doesn’t have the read_returns permission, which an Admin can add in Shopify.', 'without a restock'],
    ['shipping_changed', 'It didn’t go out. What has shipped on this order in Shopify isn’t what this restock was approved for.', 'Read the order again'],
    ['return_processed', 'It didn’t go out. A return with one of these items was already processed, and Inhouse can’t pay back a processed return yet. If the customer is still owed money, refund it in Shopify.', 'with or without a restock'],
    ['refund_refused', 'It didn’t go out. Shopify wouldn’t work out this refund. Check the order in Shopify and refund it there.', 'don’t propose this refund again'],
  ])('a refund the hub refuses as %s says why on its card, and tells the agent what to do next', (why, card, next) => {
    const refused = outcomeOf({ value: { ok: false, error: { code: 'upstream_rejected', message: `upstream rejected the request: ${why}` }, sent: 'no' } })
    if (refused.kind !== 'failed') throw new Error(refused.kind)
    expect(failedText(failedJson(refused))).toBe(card)
    expect(failedForAgent(failedJson(refused))).toContain(next)
  })
})

describe('order words never carry Shopify\'s internal numbers', () => {
  const names = orderNamesOf({ rows: [{ ref: 'Order 9001', order: '#1311' }, { ref: 'Order 9002', order: '#1312' }, { ref: 'Order 9003', notFound: true }] })

  it('a sent ref names each order as the shop does', () => {
    expect(sentText(JSON.stringify({ ref: 'order 9001: vip' }), names)).toBe('Sent. order #1311: vip')
    expect(sentText(JSON.stringify({ ref: '#ops-alerts (1712000000.000100)' }))).toBe('Sent.')
    expect(sentText(JSON.stringify({ ref: 'orders 9001, 9002: removed vip' }), names)).toBe('Sent. orders #1311, #1312: removed vip')
    expect(sentText(JSON.stringify({ ref: 'refund 77 on order 9002: 10.00 USD' }), names)).toBe('Sent. refund on order #1312: 10.00 USD')
    // A tag that reads as an order is the change, not an order to name.
    expect(sentText(JSON.stringify({ ref: 'order 9001: order 9002' }), names)).toBe('Sent. order #1311: order 9002')
  })

  it('an order with no name read is counted, not numbered', () => {
    expect(sentText(JSON.stringify({ ref: 'order 9003: vip' }), names)).toBe('Sent. 1 order: vip')
    expect(sentText(JSON.stringify({ ref: 'orders 9001, 9003: vip' }), names)).toBe('Sent. 2 orders: vip')
    expect(sentText(JSON.stringify({ ref: 'order 9001: vip' }))).toBe('Sent. 1 order: vip')
  })

  it('a draft order keeps its own number and a ref-less result says only Sent', () => {
    // The hub's ref carries the draft's store name ("#D12"), the number a store owner knows it by.
    expect(sentText(JSON.stringify({ ref: 'draft order #D12: 2 items' }), names)).toBe('Sent. draft order #D12: 2 items')
    expect(sentText(null, names)).toBe('Sent.')
  })

  it('a refund someone has to pay by hand says so once sent, to the person and to the agent', () => {
    const ref = 'refund 77 on order 9001: 24.90 USD. Shopify only recorded it, so someone has to pay the customer 24.90 USD by hand'
    expect(sentText(JSON.stringify({ ref }), names)).toBe('Sent. refund on order #1311: 24.90 USD. Shopify only recorded it, so someone has to pay the customer 24.90 USD by hand')
    expect(ACTION_WORDS.sent(ref)).toBe(`Done. It went out: ${ref}.`)
  })

  it('a refund drops its own id and a stock change drops its location and item numbers', () => {
    expect(sentText(JSON.stringify({ ref: 'refund 77 on order 9001: 10.00 USD' }), names)).toBe('Sent. refund on order #1311: 10.00 USD')
    expect(sentText(JSON.stringify({ ref: 'stock +20 at location 601 (item 8001)' }))).toBe('Sent. stock +20')
    expect(sentText(JSON.stringify({ ref: 'overselling stopped (variant 7001)' }))).toBe('Sent. overselling stopped')
    expect(sentText(JSON.stringify({ ref: 'selling paused, was active (product 5001)' }))).toBe('Sent. selling paused, was active')
    expect(sentText(JSON.stringify({ ref: 'order 9001 put on hold (holds 501, 502)' }), new Map([['9001', '#1311']]))).toBe('Sent. order #1311 put on hold')
    expect(sentText(JSON.stringify({ ref: 'Inhouse hold released on order 9001, another hold still stops it (hold 501)' }), new Map([['9001', '#1311']]))).toBe('Sent. Inhouse hold released on order #1311, another hold still stops it')
    expect(sentText(JSON.stringify({ ref: 'stock -5 at location 602 (item 8001)' }))).toBe('Sent. stock -5')
    expect(sentText(JSON.stringify({ ref: 'return #1311-R1 processed, 3 units restocked at location 601, no refund issued' }))).toBe('Sent. return #1311-R1 processed, 3 units restocked, no refund issued')
  })

  it('the groups of a partly-sent call', () => {
    expect(partialText({ sent: ['9001', '9002'], refused: ['9003'], unclear: [] }, names)).toBe('Orders #1311, #1312 went out. 1 order was refused.')
    expect(partialText({ sent: [], refused: [], unclear: ['9001'] }, names)).toBe('Order #1311 is unclear.')
  })

  prop.prop([fc.array(fc.integer({ min: 1, max: 9_999_999 }), { minLength: 1, maxLength: 5 })])('no outcome text holds an order number it has no name for', nums => {
    const ids = [...new Set(nums.map(String))]
    const sent = sentText(JSON.stringify({ ref: `${ids.length === 1 ? 'order' : 'orders'} ${ids.join(', ')}: vip` }))
    const part = partialText({ sent: ids, refused: [], unclear: [] })
    for (const id of ids) {
      // A count ("1 order") may equal an id's digits; the number never follows the word "order(s)" or stands in a list.
      expect(sent).not.toMatch(new RegExp(`orders? (\\d+, )*${id}\\b`, 'i'))
      expect(part).not.toMatch(new RegExp(`orders? (\\d+, )*${id}\\b`, 'i'))
    }
  })
})

// Per-action limits live on the tool's own page; Settings only holds the spending limit.
it('every over_limit sentence names the page the limit is set on, never Settings', () => {
  for (const t of [REFUSAL_TEXT.over_limit, LAPSE_TEXT.over_limit, LIMIT_RAISED_TEXT, WITHDRAWN_TEXT.over_limit, SWITCH_WITHDRAWN_TEXT.over_limit]) {
    expect(t).toContain('set on Shopify’s page in Plugins > Connectors')
    expect(t).not.toContain('Settings')
  }
})
