// The operation table's type (W0-A, N9): an entry typed with its own arguments fits the table, and only under its own
// key. Stage 1 M3-A: an entry's effects and approver force its class (section 0, N21, N22, N25). Checked by
// `npm run typecheck` (the @ts-expect-error lines fail the build if they stop being errors).
import { describe, expect, it } from 'vitest'
import { z } from 'zod'
import type { OperationEntry, OperationTable } from './types.ts'

const effects = { money: false, customer: false, destructive: false, access: false, unreviewed: false } as const
const tag: OperationEntry<{ orderId: string; tags: string[] }> & { key: 'shopify.order.tag_add' } = {
  key: 'shopify.order.tag_add', tool: 'shopify_order_tag_add', description: 'Adds tags to one order.', promptWords: 'add tags', pageLine: 'Adds tags.',
  args: z.strictObject({ orderId: z.string(), tags: z.array(z.string()).min(1).max(5) }), connector: 'shopify',
  scope: () => ({ shop: 'example' }), records: () => 1, units: () => 1, effects, memberMay: true, reversible: true,
  unitsLabel: 'orders', itemLine: a => `Order ${a.orderId}: add ${a.tags.join(', ')}`,
  idempotent: false, coalesces: true, defaults: { grant: { perDay: 50, unitsMax: 5 }, ceiling: { perDayMax: 200, unitsMax: 100 } },
  card: a => ({ title: `Tag order ${a.orderId}`, lines: a.tags }),
}
const post: OperationEntry<{ channel: string; text: string }> & { key: 'slack.channel.post' } = {
  key: 'slack.channel.post', tool: 'slack_channel_post', description: 'Posts to a listed channel.', promptWords: 'post a message', pageLine: 'Posts a message.',
  args: z.strictObject({ channel: z.string(), text: z.string() }), connector: 'slack',
  scope: (a, f): Record<string, string> | { refuse: 'not_listed' } => { const c = f.listedChannels.find(x => x.name === a.channel); return c ? { channelId: c.id } : { refuse: 'not_listed' } },
  records: () => 1, units: () => 1, unitsLabel: 'posts', itemLine: a => `${a.channel}: ${a.text}`, effects, memberMay: true,
  reversible: false, idempotent: false, coalesces: false, defaults: { grant: { perDay: 50, unitsMax: 1 }, ceiling: { perDayMax: 200, unitsMax: 1 } },
  card: a => ({ title: `Post to ${a.channel}`, lines: [a.text] }),
}

// Stage 1 M3-S1: the table's other two keys, each an entry of its own.
const untag = { ...tag, key: 'shopify.order.tag_remove' as const, tool: 'shopify_order_tag_remove' }
const draft = { ...tag, key: 'shopify.draft_order.create' as const, tool: 'shopify_draft_order_create' }
// Stage 1 M3-S2: three more keys, made-up entries of their own (the class rules are checked below and in operations.test.ts).
const restock = { ...tag, key: 'shopify.inventory.restock' as const, tool: 'shopify_inventory_restock' }
const reduce = { ...tag, key: 'shopify.inventory.reduce' as const, tool: 'shopify_inventory_reduce' }
const refund = { ...tag, key: 'shopify.refund.create' as const, tool: 'shopify_refund_create' }
const m3s2 = {
  'shopify.inventory.restock': restock, 'shopify.inventory.reduce': reduce, 'shopify.refund.create': refund,
  'shopify.product.stop_overselling': { ...tag, key: 'shopify.product.stop_overselling' as const, tool: 'shopify_product_stop_overselling' },
  'shopify.product.allow_overselling': { ...tag, key: 'shopify.product.allow_overselling' as const, tool: 'shopify_product_allow_overselling' },
  'shopify.product.pause_selling': { ...tag, key: 'shopify.product.pause_selling' as const, tool: 'shopify_product_pause_selling' },
  'shopify.product.resume_selling': { ...tag, key: 'shopify.product.resume_selling' as const, tool: 'shopify_product_resume_selling' },
  'shopify.order.hold': { ...tag, key: 'shopify.order.hold' as const, tool: 'shopify_order_hold' },
  'shopify.order.release_hold': { ...tag, key: 'shopify.order.release_hold' as const, tool: 'shopify_order_release_hold' },
}
// Stage 1 M4-W2: a connection's write, a made-up entry of its own class (unreviewed, admins only, exact only).
const mcpCall: OperationEntry<{ text: string }> & { key: 'mcp.tool.call' } = {
  key: 'mcp.tool.call', tool: 'mcp.tool.call', description: 'Made up.', promptWords: 'made up', args: z.strictObject({ text: z.string() }), connector: 'mcp',
  scope: () => ({ connection: 'mcp:notes' }), records: () => 1, units: () => 1, unitsLabel: 'calls', itemLine: a => a.text,
  effects: { money: false, customer: false, destructive: false, access: false, unreviewed: true }, memberMay: false, reversible: false,
  idempotent: false, coalesces: false, defaults: { grant: null }, card: a => ({ title: 'Use', lines: [a.text] }),
}
// One that stays in Inhouse, a made-up entry of its own class (money, exact only, no ceiling).
const own: OperationEntry<{ text: string }> & { key: 'purchase_order.create' } = {
  key: 'purchase_order.create', tool: 'purchase_order_create', description: 'Made up.', promptWords: 'made up', args: z.strictObject({ text: z.string() }), connector: 'inhouse',
  scope: () => ({}), records: () => 1, units: () => 1, unitsLabel: 'units', itemLine: a => a.text, amount: () => ({ minor: 1, currency: 'USD' }),
  effects: { money: true, customer: false, destructive: false, access: false, unreviewed: false }, memberMay: true, reversible: true,
  idempotent: false, coalesces: false, defaults: { grant: null }, card: a => ({ title: 'Order', lines: [a.text] }),
}
const m4 = { 'mcp.tool.call': mcpCall, 'purchase_order.create': own }

describe('OperationTable', () => {
  it('takes each entry under its own key only', () => {
    const table: OperationTable = { 'shopify.order.tag_add': tag, 'slack.channel.post': post, 'shopify.order.tag_remove': untag, 'shopify.draft_order.create': draft, ...m3s2, ...m4 }
    // @ts-expect-error: an entry under another operation's key
    const swapped: OperationTable = { 'shopify.order.tag_add': post, 'slack.channel.post': tag, 'shopify.order.tag_remove': untag, 'shopify.draft_order.create': draft, ...m3s2, ...m4 }
    // @ts-expect-error: a missing operation
    const missing: OperationTable = { 'shopify.order.tag_add': tag, 'slack.channel.post': post, 'shopify.order.tag_remove': untag, 'shopify.draft_order.create': draft, ...m3s2 }
    expect(Object.keys(table)).toEqual(['shopify.order.tag_add', 'slack.channel.post', 'shopify.order.tag_remove', 'shopify.draft_order.create', 'shopify.inventory.restock', 'shopify.inventory.reduce', 'shopify.refund.create', 'shopify.product.stop_overselling', 'shopify.product.allow_overselling', 'shopify.product.pause_selling', 'shopify.product.resume_selling', 'shopify.order.hold', 'shopify.order.release_hold', 'mcp.tool.call', 'purchase_order.create'])
    expect([swapped, missing]).toHaveLength(2)
  })
})

// A made-up refund and stock reduction, with only what the class rules look at. Ways it can go wrong, written first: a
// money or destructive operation that collects into a batch; an admin-only one that does (a batch would need an
// admin); money without an amount, or an amount on an operation that moves none; a destructive one marked reversible;
// grant defaults on an operation no grant can cover.
type Refund = { orderId: string; minor: number }
const base = {
  key: 'shopify.order.tag_add' as const, tool: 'made_up', description: 'Made up.', promptWords: 'made up', pageLine: 'Made up.', args: z.strictObject({ orderId: z.string(), minor: z.int() }),
  connector: 'shopify' as const, scope: () => ({ shop: 'example' }), records: () => 1, units: (a: Refund) => a.minor, unitsLabel: 'minor units',
  itemLine: (a: Refund) => `Order ${a.orderId}: refund ${a.minor}`, idempotent: false as const, card: (a: Refund) => ({ title: `Refund ${a.orderId}`, lines: [] }),
}
const money = { money: true, customer: true, destructive: false, access: false, unreviewed: false } as const
const destructive = { money: false, customer: false, destructive: true, access: false, unreviewed: false } as const
const exactOnly = { grant: null, ceiling: { perDayMax: 1, unitsMax: 50_000 } }
const amount = (a: Refund) => ({ minor: a.minor, currency: 'USD' })

describe('OperationEntry classes (M3-A)', () => {
  it('takes each class as the plan writes it', () => {
    const refund: OperationEntry<Refund> = { ...base, effects: money, memberMay: false, reversible: false, coalesces: false, amount, defaults: exactOnly }
    const reduce: OperationEntry<Refund> = { ...base, effects: destructive, memberMay: true, reversible: false, coalesces: false, defaults: exactOnly }
    const adminOnly: OperationEntry<Refund> = { ...base, effects, memberMay: false, reversible: true, coalesces: false, defaults: { ...exactOnly, grant: { perDay: 1, unitsMax: 1 } } }
    expect([refund, reduce, adminOnly]).toHaveLength(3)
  })
  it('refuses what breaks a class rule', () => {
    // @ts-expect-error: money never coalesces
    const a: OperationEntry<Refund> = { ...base, effects: money, memberMay: false, reversible: false, coalesces: true, amount, defaults: exactOnly }
    // @ts-expect-error: money defines its amount
    const b: OperationEntry<Refund> = { ...base, effects: money, memberMay: false, reversible: false, coalesces: false, defaults: exactOnly }
    // @ts-expect-error: no amount on an operation that moves no money
    const c: OperationEntry<Refund> = { ...base, effects: destructive, memberMay: true, reversible: false, coalesces: false, amount, defaults: exactOnly }
    // @ts-expect-error: destructive never coalesces
    const d: OperationEntry<Refund> = { ...base, effects: destructive, memberMay: true, reversible: false, coalesces: true, defaults: exactOnly }
    // @ts-expect-error: destructive isn't reversible
    const e: OperationEntry<Refund> = { ...base, effects: destructive, memberMay: true, reversible: true, coalesces: false, defaults: exactOnly }
    // @ts-expect-error: admin-only never coalesces (a batch would need an admin)
    const f: OperationEntry<Refund> = { ...base, effects, memberMay: false, reversible: true, coalesces: true, defaults: exactOnly }
    // @ts-expect-error: money names no grant defaults (no grant covers it)
    const g: OperationEntry<Refund> = { ...base, effects: money, memberMay: false, reversible: false, coalesces: false, amount, defaults: { ...exactOnly, grant: { perDay: 1, unitsMax: 1 } } }
    expect([a, b, c, d, e, f, g]).toHaveLength(7)
  })

  // Stage 1 M4 (M4-A, N46): an unreviewed tool's write. Ways it can go wrong, written first: a member may approve it, it
  // collects into a batch, a grant can cover it, it claims to be reversible, it sets another effect beside `unreviewed`
  // (its card would name that guardrail instead), or a compiled operation sets `unreviewed`.
  it('takes the unreviewed class only as N46 writes it', () => {
    const unreviewed = { money: false, customer: false, destructive: false, access: false, unreviewed: true } as const
    // No page line and no ceiling row (one-door slice 4): its listing and its own OK govern it.
    const { pageLine: _line, ...unlined } = base
    const mcp = { ...unlined, connector: 'mcp' as const }
    const noRow = { grant: null }
    const ok: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: false, reversible: false, coalesces: false, defaults: noRow }
    // @ts-expect-error: a member never approves it
    const a: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: true, reversible: false, coalesces: false, defaults: noRow }
    // @ts-expect-error: it never collects into a batch
    const b: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: false, reversible: false, coalesces: true, defaults: noRow }
    // @ts-expect-error: no grant covers it
    const c: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: false, reversible: false, coalesces: false, defaults: { ...noRow, grant: { perDay: 1, unitsMax: 1 } } }
    // @ts-expect-error: it isn't reversible
    const d: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: false, reversible: true, coalesces: false, defaults: noRow }
    // @ts-expect-error: no other effect beside it
    const e: OperationEntry<Refund> = { ...mcp, effects: { ...unreviewed, customer: true }, memberMay: false, reversible: false, coalesces: false, defaults: noRow }
    // @ts-expect-error: a reviewed, harmless operation can't set it
    const f: OperationEntry<Refund> = { ...base, effects: { ...effects, unreviewed: true }, memberMay: true, reversible: true, coalesces: true, defaults: { ...exactOnly, grant: { perDay: 1, unitsMax: 1 } } }
    // @ts-expect-error: nor can money
    const g: OperationEntry<Refund> = { ...base, effects: { ...money, unreviewed: true }, memberMay: false, reversible: false, coalesces: false, amount, defaults: exactOnly }
    // @ts-expect-error: an unreviewed write goes to a connection, never a compiled connector's account
    const h: OperationEntry<Refund> = { ...base, effects: unreviewed, memberMay: false, reversible: false, coalesces: false, defaults: exactOnly }
    // @ts-expect-error: a connection's write is unreviewed: a reviewed, grantable mcp entry doesn't typecheck
    const i: OperationEntry<Refund> = { ...mcp, effects, memberMay: true, reversible: true, coalesces: true, defaults: { ...exactOnly, grant: { perDay: 1, unitsMax: 1 } } }
    // @ts-expect-error: nor does an mcp entry with any other reviewed class
    const j: OperationEntry<Refund> = { ...mcp, effects: destructive, memberMay: true, reversible: false, coalesces: false, defaults: exactOnly }
    // @ts-expect-error: it has no ceiling row (one-door slice 4)
    const k: OperationEntry<Refund> = { ...mcp, effects: unreviewed, memberMay: false, reversible: false, coalesces: false, defaults: exactOnly }
    // @ts-expect-error: nor a line on the ceiling's page
    const l: OperationEntry<Refund> = { ...mcp, pageLine: 'Made up.', effects: unreviewed, memberMay: false, reversible: false, coalesces: false, defaults: noRow }
    expect([ok, a, b, c, d, e, f, g, h, i, j, k, l]).toHaveLength(13)
  })
})
