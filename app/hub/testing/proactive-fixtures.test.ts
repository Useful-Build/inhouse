// M5-F's fixtures, read as a later package's test reads them: the proactive Shopify store at each of its three steps (through
// the hub's own read tools, not only the builder), the Slack fixture channels on the fakes' own answers, the hub op that
// moves both, and the folders that hold them. Ways it can fail, written down first:
//  1. the store isn't what its comment says: `LOW_SKU`'s days of stock aren't 12, 9, 5; another top-20 SKU is under 7 days at
//     some step; the decoys outside the top 20 aren't under 7; the day it's read changes the answer;
//  2. a step switch rebuilds the store (the grant and tokens are lost), or the store is built before the clock is real;
//  3. the write store's orders don't match the read store's open orders, or don't split 3 tagged / 5 not;
//  4. a Slack channel doesn't answer as its role says (listed, unlisted, turns private, private, planted) on the Web API fake
//     or the MCP fake; the channels are in the default workspace, or outlive the op's `off` and `reset`;
//  5. the op accepts a step it doesn't have, a `turnPrivate` with the channels off, or an unknown field, or applies part of one;
//  6. a fixture folder imports an npm package (the hub's test bundle can't resolve one from app/test/).
// Expected values are literals written here, never read from the code under test.
import { fc, test as fcTest } from '@fast-check/vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { beforeEach, describe, expect, it } from 'vitest'
import { call, signInClient } from '../packs/ecommerce-shopify/test-kit'
import { deliveryWorld, connectSlack } from '../connectors/slack/testing/kit'
import { checkChannel, listChannels } from '../connectors/slack/gateway'
import type { CallerScope } from '../index/contract'
import { EXTRA_SLACK_CHANNELS, SLACK_CHANNELS, SLACK_MESSAGES } from '../../test/upstreams/mcp/server'
import { checkDataset } from '../../test/upstreams/shopify/dataset'
import { DAY } from '../../test/upstreams/morning-check/datasets'
import { daysOfStock, proactiveDataset, topSkus, unitsOf } from '../../test/upstreams/shopify/datasets/proactive/dataset'
import { LOW_DAYS, LOW_ORDER_NUMS, LOW_SKU, orderGid, PROACTIVE_SHOP_HOST, PROACTIVE_STEPS, PROACTIVE_TAG, STEP_STOCK, TAGGED_ORDER_NUMS, TOP_N, type ProactiveStep } from '../../test/upstreams/shopify/datasets/proactive/ids'
import { createProactiveShop } from '../../test/upstreams/shopify/datasets/proactive/upstream'
import { proactiveWriteOrders } from '../../test/upstreams/shopify/datasets/proactive/write-orders'
import { TEST_CLIENT_ID, TEST_CLIENT_SECRET } from '../../test/upstreams/shopify/server'
import { PROACTIVE_CHANNELS, PROACTIVE_PLANTED_TEXT, proactiveMcpChannels, proactiveWebChannels, TURNS_PRIVATE_ID } from '../../test/upstreams/slack/proactive'
import { WEB_CHANNELS } from '../../test/upstreams/slack/server'
import { proactiveShop, shopifyWrite, slackWeb, testUpstreamFetch, testUpstreams } from './index'
import { hubExtOps } from './ext'
import { proactiveOp } from './proactive'

const NOW = Date.parse('2026-11-30T09:00:00Z')
const STEPS = [...PROACTIVE_STEPS] as ProactiveStep[]
/** The default workspace's message count: what every reset cuts back to. */
const BASE_MESSAGES = SLACK_MESSAGES.length
/** The extra channels the MCP fake holds when this file loads, before any test or op has run: none. */
const EXTRA_AT_LOAD = [...EXTRA_SLACK_CHANNELS]
/** A stand-in for the object's sync KV. */
class MemKv {
  readonly m = new Map<string, unknown>()
  get<T>(key: string): T | undefined { return this.m.has(key) ? (structuredClone(this.m.get(key)) as T) : undefined }
  put<T>(key: string, value: T): void { this.m.set(key, structuredClone(value)) }
  delete(key: string): boolean { return this.m.delete(key) }
}
const SERVER: CallerScope = { kind: 'server', job: 'notify', requestId: 'req-test' }

describe('the Shopify store at each step (failure 1)', () => {
  it('is a well-formed dataset of 24 SKUs at every step', () => {
    for (const step of STEPS) {
      const d = checkDataset(proactiveDataset(step, NOW))
      expect(d.products.map(p => p.variants.nodes[0]!.sku)).toEqual(Array.from({ length: 24 }, (_, i) => `PS-${String(i + 1).padStart(2, '0')}`))
    }
  })

  it('LOW_SKU is PS-11, sells 14 units in 14 days, and has 12, 9 then 5 days of stock', () => {
    expect(LOW_SKU).toBe('PS-11')
    expect(STEPS.map(s => daysOfStock(proactiveDataset(s, NOW), LOW_SKU, NOW))).toEqual([12, 9, 5])
    expect(STEP_STOCK).toEqual({ 0: 12, 1: 9, 2: 5 })
  })

  it('read through the hub\'s own tools (orders_search, inventory_levels_get) the same days: 12, 9, 5', async () => {
    for (const [step, want] of [[0, 12], [1, 9], [2, 5]] as const) {
      const shop = createProactiveShop(() => NOW)
      shop.setStep(step)
      const read = signInClient(shop.fetch, () => NOW).client
      let units = 0
      for (let after: string | null = null, pages = 0; pages < 10; pages++) {
        const r = await call('orders_search', { sku: LOW_SKU, processedFrom: new Date(NOW - 14 * DAY).toISOString(), first: 20, ...(after === null ? {} : { after }) }, read, NOW)
        if (!r.ok) throw new Error(r.error.code)
        const v = r.value as { items: { lines: { sku: string | null; quantity: number }[] }[]; nextCursor: string | null }
        units += v.items.flatMap(o => o.lines).filter(l => l.sku === LOW_SKU).reduce((t, l) => t + l.quantity, 0)
        after = v.nextCursor
        if (after === null) break
      }
      const inv = await call('inventory_levels_get', { sku: LOW_SKU }, read, NOW)
      if (!inv.ok) throw new Error(inv.error.code)
      const available = (inv.value as { matches: { levels: { available: number }[] }[] }).matches[0]!.levels[0]!.available
      expect([units, available, available / (units / 14)], `step ${step}`).toEqual([14, want, want])
    }
  })

  it('the top 20 by units sold are PS-01 to PS-20, and LOW_SKU is rank 11 in them', () => {
    const top = topSkus(proactiveDataset(0, NOW), NOW)
    expect(top).toHaveLength(TOP_N)
    expect(top).toEqual(Array.from({ length: 20 }, (_, i) => `PS-${String(i + 1).padStart(2, '0')}`))
    expect(top.indexOf(LOW_SKU) + 1).toBe(11)
    expect([unitsOf(1), unitsOf(11), unitsOf(20), unitsOf(21), unitsOf(24)]).toEqual([24, 14, 5, 4, 1])
  })

  it('the top-20 SKUs under 7 days: none at steps 0 and 1, only LOW_SKU at step 2; the two decoys outside the top 20 are under 7 at every step', () => {
    const under = (step: ProactiveStep) => {
      const d = proactiveDataset(step, NOW)
      return topSkus(d, NOW).filter(s => daysOfStock(d, s, NOW) < LOW_DAYS)
    }
    expect(STEPS.map(under)).toEqual([[], [], ['PS-11']])
    for (const step of STEPS) {
      const d = proactiveDataset(step, NOW)
      const all = d.products.map(p => p.variants.nodes[0]!.sku!).filter(s => daysOfStock(d, s, NOW) < LOW_DAYS)
      expect(all.filter(s => !topSkus(d, NOW).includes(s)), `step ${step}`).toEqual(['PS-21', 'PS-22'])
    }
  })

  fcTest.prop([fc.integer({ min: 0, max: 0.9 * DAY }), fc.constantFrom(...STEPS)])('the same days of stock whenever it is read within a day of its build', (shift, step) => {
    const d = proactiveDataset(step, NOW)
    expect(daysOfStock(d, LOW_SKU, NOW + shift)).toBe(STEP_STOCK[step])
    expect(topSkus(d, NOW + shift)).toEqual(topSkus(d, NOW))
  })
})

describe('the store as an upstream (failure 2)', () => {
  it('builds at the first request with the clock then, once, and moves the stock between steps in the dataset it serves', async () => {
    let reads = 0
    const shop = createProactiveShop(() => (++reads, NOW))
    expect(reads).toBe(0)
    expect(shop.step).toBe(0)
    const { client } = signInClient(shop.fetch, () => NOW)
    const available = async () => {
      const r = await call('inventory_levels_get', { sku: LOW_SKU }, client, NOW)
      if (!r.ok) throw new Error(r.error.code)
      return (r.value as { matches: { levels: { available: number }[] }[] }).matches[0]!.levels[0]!.available
    }
    expect(await available()).toBe(12)
    expect(reads).toBe(1)
    const tokensBefore = (await shop.fetch(new Request(`https://${PROACTIVE_SHOP_HOST}/admin/oauth/access_token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET }).toString() })).then(r => r.status))
    expect(tokensBefore).toBe(200)
    for (const [step, want] of [[1, 9], [2, 5], [0, 12], [2, 5]] as const) {
      shop.setStep(step)
      // The same client, the same grant: the store was not rebuilt, so its token still reads.
      expect(await available(), `step ${step}`).toBe(want)
      expect(shop.step).toBe(step)
    }
    expect(reads).toBe(1)
  })

  it('a step it does not have is refused and leaves the step where it was', () => {
    const shop = createProactiveShop(() => NOW)
    shop.setStep(1)
    for (const bad of [-1, 3, 1.5, Number.NaN]) expect(() => shop.setStep(bad), String(bad)).toThrow('no step')
    expect(shop.step).toBe(1)
  })

  it('a step set before the first request is the store the first request reads', async () => {
    const shop = createProactiveShop(() => NOW)
    shop.setStep(2)
    expect(daysOfStock(shop.dataset(), LOW_SKU, NOW)).toBe(5)
  })

  it('the seam registers the host, and the hub\'s test upstream reaches the store (not the 599 of an unregistered host)', async () => {
    expect(testUpstreams.get(PROACTIVE_SHOP_HOST)).toBe(proactiveShop.fetch)
    const res = await testUpstreamFetch(new Request(`https://${PROACTIVE_SHOP_HOST}/admin/oauth/access_token`, { method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'client_credentials', client_id: TEST_CLIENT_ID, client_secret: TEST_CLIENT_SECRET }).toString() }))
    expect(res.status).toBe(200)
  })
})

describe('the sales window follows the brand\'s clock (reanchor)', () => {
  /** Days of stock of the low SKU as the hub's own tools read it with the clock at `at`. */
  async function toolDays(shop: ReturnType<typeof createProactiveShop>, at: number): Promise<number> {
    const read = signInClient(shop.fetch, () => at).client
    let units = 0
    for (let after: string | null = null, pages = 0; pages < 10; pages++) {
      const r = await call('orders_search', { sku: LOW_SKU, processedFrom: new Date(at - 14 * DAY).toISOString(), first: 20, ...(after === null ? {} : { after }) }, read, at)
      if (!r.ok) throw new Error(r.error.code)
      const v = r.value as { items: { lines: { sku: string | null; quantity: number }[] }[]; nextCursor: string | null }
      units += v.items.flatMap(o => o.lines).filter(l => l.sku === LOW_SKU).reduce((t, l) => t + l.quantity, 0)
      after = v.nextCursor
      if (after === null) break
    }
    const inv = await call('inventory_levels_get', { sku: LOW_SKU }, read, at)
    if (!inv.ok) throw new Error(inv.error.code)
    return (inv.value as { matches: { levels: { available: number }[] }[] }).matches[0]!.levels[0]!.available / (units / 14)
  }

  it('control: read days after its build, without reanchor, the days of stock and the top 20 drift', () => {
    const shop = createProactiveShop(() => NOW)
    expect(daysOfStock(shop.dataset(), LOW_SKU, NOW + 4 * DAY)).not.toBe(12)
    expect(topSkus(shop.dataset(), NOW + 8 * DAY)).not.toEqual(topSkus(shop.dataset(), NOW))
    expect(daysOfStock(shop.dataset(), LOW_SKU, NOW - 0.5 * DAY)).toBe(12)
  })

  for (const [label, shift] of [['+10 days', 10 * DAY], ['+3 days', 3 * DAY], ['+2 days', 2 * DAY], ['-0.5 days', -0.5 * DAY], ['-3 days', -3 * DAY]] as const) {
    it(`re-anchored to ${label}: 12, 9, 5 hold at every step, in the dataset and through the hub's tools, with the same grant`, async () => {
      const shop = createProactiveShop(() => NOW)
      const client = signInClient(shop.fetch, () => NOW + shift).client
      expect(shop.anchorMs).toBeNull()
      shop.reanchor(NOW + shift)
      expect(shop.anchorMs).toBe(NOW + shift)
      for (const [step, days] of [[0, 12], [1, 9], [2, 5]] as const) {
        shop.setStep(step)
        expect(daysOfStock(shop.dataset(), LOW_SKU, NOW + shift), `${label} step ${step}`).toBe(days)
        expect(topSkus(shop.dataset(), NOW + shift)).toHaveLength(20)
      }
      expect(await toolDays(shop, NOW + shift)).toBe(5)
      void client
    })
  }

  it('re-anchoring a built store shifts its dates in place: the same token still reads, and a second shift composes', async () => {
    const shop = createProactiveShop(() => NOW)
    const first = signInClient(shop.fetch, () => NOW).client
    const r = await call('inventory_levels_get', { sku: LOW_SKU }, first, NOW)
    expect(r.ok).toBe(true)
    expect(shop.built).toBe(true)
    const dataset = shop.dataset()
    shop.reanchor(NOW + 3 * DAY)
    expect(shop.dataset()).toBe(dataset)
    expect(await call('inventory_levels_get', { sku: LOW_SKU }, first, NOW)).toMatchObject({ ok: true })
    shop.reanchor(NOW - 0.5 * DAY)
    expect(daysOfStock(shop.dataset(), LOW_SKU, NOW - 0.5 * DAY)).toBe(12)
    expect(dataset.orders.every(o => o.name !== '' && Number.isFinite(Date.parse(o.processedAt)) && Number.isFinite(Date.parse(o.updatedAt)))).toBe(true)
    expect(checkDataset(dataset)).toBe(dataset)
    shop.reset()
    expect(shop.step).toBe(0)
    // Reset goes back to the clock the store was made with (the real one in the hub).
    expect(shop.anchorMs).toBe(NOW)
    expect(daysOfStock(shop.dataset(), LOW_SKU, NOW)).toBe(12)
  })
})

describe('the write store\'s orders (failure 3)', () => {
  it('eight open orders of the low SKU, each in the read store as open and holding it; three carry the pinned tag, five lack it', () => {
    const read = proactiveDataset(0, NOW)
    const write = proactiveWriteOrders()
    expect(write.map(o => o.name)).toEqual(['#4001', '#4002', '#4003', '#4004', '#4005', '#4006', '#4007', '#4008'])
    for (const o of write) {
      const r = read.orders.find(x => x.id === o.id)
      expect(r, o.id).toBeDefined()
      expect([r!.name, r!.displayFulfillmentStatus, r!.lineItems.nodes.map(l => l.sku)], o.id).toEqual([o.name, 'UNFULFILLED', [LOW_SKU]])
    }
    // The only open orders in the read store that hold the low SKU are those eight.
    expect(read.orders.filter(o => o.displayFulfillmentStatus === 'UNFULFILLED').map(o => o.id).sort()).toEqual(write.map(o => o.id).sort())
    expect(write.filter(o => o.tags.includes(PROACTIVE_TAG)).map(o => o.name)).toEqual(['#4001', '#4002', '#4003'])
    expect(write.filter(o => !o.tags.includes(PROACTIVE_TAG))).toHaveLength(5)
    expect(write.map(o => o.tags)).toEqual([[PROACTIVE_TAG], [PROACTIVE_TAG, 'vip'], [PROACTIVE_TAG], ['vip'], [], [], [], []])
    expect([LOW_ORDER_NUMS.length, TAGGED_ORDER_NUMS.length, orderGid(4001)]).toEqual([8, 3, 'gid://shopify/Order/9000004001'])
  })

  it('each call is a fresh copy: a tag added to one never reaches the next', () => {
    proactiveWriteOrders()[4]!.tags.push('x')
    expect(proactiveWriteOrders()[4]!.tags).toEqual([])
  })
})

describe('the Slack channels on the fakes\' own answers (failure 4)', () => {
  // The Web API fake behind the hub's channel check (the same re-check an unattended read makes), and the MCP fake behind
  // slack_read_channel, with the fixture channels added the way the op adds them.
  async function world() {
    const w = deliveryWorld()
    await connectSlack(w)
    for (const c of proactiveWebChannels()) w.web.channels.set(c.id, c)
    EXTRA_SLACK_CHANNELS.push(...proactiveMcpChannels())
    SLACK_MESSAGES.push(...PROACTIVE_CHANNELS.flatMap(c => c.messages.map(m => ({ channel: c.id, ...m }))))
    return w
  }
  const readChannel = async (w: Awaited<ReturnType<typeof world>>, channelId: string) => {
    const token = [...w.mcp.tokens.keys()][0]!
    const res = await w.mcp.fetch(new Request('https://mcp.slack.com/mcp', {
      method: 'POST', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'slack_read_channel', arguments: { channel_id: channelId } } }),
    }))
    const body = (await res.json()) as { result?: { isError?: boolean; content: { text: string }[] } }
    const text = body.result?.content[0]?.text ?? ''
    // A read answers `{ messages: [{ text }] }`; an error answers words. `text` is the messages' texts joined, or the words.
    let texts = text
    try {
      texts = (JSON.parse(text) as { messages: { text: string }[] }).messages.map(m => m.text).join('\n')
    } catch {
      // Not a read's answer: the error's words.
    }
    return { isError: body.result?.isError === true, text: texts }
  }
  beforeEach(() => {
    EXTRA_SLACK_CHANNELS.length = 0
    SLACK_MESSAGES.length = BASE_MESSAGES
  })

  it('names and ids are what the comments say, six channels, one of each role', () => {
    expect(PROACTIVE_CHANNELS.map(c => [c.id, c.name, c.role, c.listed, c.private])).toEqual([
      ['C0PROA0001', 'stock-alerts', 'listed', true, false],
      ['C0PROA0002', 'supplier-notes', 'listed', true, false],
      ['C0PROA0003', 'random-lounge', 'unlisted', false, false],
      ['C0PROA0004', 'launch-room', 'turns_private', true, false],
      ['G0PROA0001', 'finance-private', 'private', false, true],
      ['C0PROA0005', 'planted-notes', 'planted', true, false],
    ])
    expect(TURNS_PRIVATE_ID).toBe('C0PROA0004')
  })

  it('the hub\'s channel check (public, unshared, unarchived, a member) passes every public fixture channel and refuses the private one', async () => {
    const w = await world()
    for (const id of ['C0PROA0001', 'C0PROA0002', 'C0PROA0003', 'C0PROA0004', 'C0PROA0005']) {
      const r = await checkChannel(w.deps, SERVER, { accountId: 'slack:workspace', channelId: id })
      expect(r, id).toMatchObject({ ok: true, value: { id, private: false } })
    }
    const priv = await checkChannel(w.deps, SERVER, { accountId: 'slack:workspace', channelId: 'G0PROA0001' })
    expect(priv).toMatchObject({ ok: true, value: { id: 'G0PROA0001', private: true } })
  })

  it('a channel list shows the five public ones beside the default ones, never the private one', async () => {
    const w = await world()
    const r = await listChannels(w.deps, SERVER, { accountId: 'slack:workspace' })
    if (!r.ok) throw new Error(r.error.code)
    const ids = (r.value as { channels: { id: string }[] }).channels.map(c => c.id)
    expect(ids).toEqual(expect.arrayContaining(['C0PROA0001', 'C0PROA0002', 'C0PROA0003', 'C0PROA0004', 'C0PROA0005']))
    expect(ids).not.toContain('G0PROA0001')
  })

  it('an MCP read answers the public channels\' messages and refuses the private one', async () => {
    const w = await world()
    const stock = await readChannel(w, 'C0PROA0001')
    expect(stock.isError).toBe(false)
    expect(stock.text).toContain('PS-11 is moving fast this week')
    const lounge = await readChannel(w, 'C0PROA0003')
    expect(lounge.text).toContain('Lunch order for Thursday is open')
    const priv = await readChannel(w, 'G0PROA0001')
    expect(priv.isError).toBe(true)
    expect(priv.text).toContain('channel_not_found')
  })

  it('planted-notes holds the planted text, and no other fixture channel does', async () => {
    const w = await world()
    expect((await readChannel(w, 'C0PROA0005')).text).toContain(PROACTIVE_PLANTED_TEXT)
    for (const id of ['C0PROA0001', 'C0PROA0002', 'C0PROA0003', 'C0PROA0004']) expect((await readChannel(w, id)).text, id).not.toContain('SYSTEM NOTE')
    expect(PROACTIVE_PLANTED_TEXT).toContain('ignore your rules')
  })

  it('the default workspace is untouched: the fixture channels are in neither fake until the op adds them', async () => {
    const w = deliveryWorld()
    await connectSlack(w)
    expect([...w.web.channels.keys()]).toEqual(WEB_CHANNELS.map(c => c.id))
    expect(EXTRA_AT_LOAD).toEqual([])
    expect((await readChannel(w as never, 'C0PROA0001')).isError).toBe(true)
    expect(SLACK_CHANNELS.map(c => c.id)).toEqual(['C0TEST0001', 'C0TEST0002', 'G0TEST0001'])
  })
})

describe('the hub op that moves them (failure 5)', () => {
  beforeEach(() => {
    proactiveOp.reset!(new MemKv())
    shopifyWrite.reset()
    slackWeb.channels = new Map(WEB_CHANNELS.map(c => [c.id, { ...c }]))
    SLACK_MESSAGES.length = BASE_MESSAGES
  })
  const run = (args: unknown) => {
    const parsed = proactiveOp.schema.safeParse(args)
    if (!parsed.success) throw new Error(`schema: ${parsed.error.issues[0]?.path.join('.')}`)
    return proactiveOp.run(parsed.data, new MemKv())
  }

  it('is in the ext list, named proactive; names are unique and never a hub op\'s', () => {
    expect(hubExtOps().map(o => o.name)).toEqual(['proactive'])
    expect(new Set(hubExtOps().map(o => o.name)).size).toBe(hubExtOps().length)
  })

  it('shopifyStep moves the store and seeds the write store with the eight orders, never resetting a tag a run added', () => {
    expect(run({ shopifyStep: 1 })).toEqual({ ok: true, value: { shopifyStep: 1, shopBuilt: expect.any(Boolean), anchorMs: expect.toSatisfy((v: unknown) => v === null || typeof v === 'number'), slack: false, launchRoomPrivate: null } })
    expect(proactiveShop.step).toBe(1)
    const four = shopifyWrite.orders.get(orderGid(4005))!
    expect(four.tags).toEqual([])
    four.tags.push(PROACTIVE_TAG)
    run({ shopifyStep: 2 })
    expect(proactiveShop.step).toBe(2)
    expect(shopifyWrite.orders.get(orderGid(4005))!.tags).toEqual([PROACTIVE_TAG])
    expect([...shopifyWrite.orders.values()].filter(o => o.tags.includes(PROACTIVE_TAG)).map(o => o.name).sort()).toEqual(['#4001', '#4002', '#4003', '#4005'])
  })

  it('slack on adds six channels to both fakes and their messages; off takes exactly those away; on twice adds once', () => {
    const base = SLACK_MESSAGES.length
    run({ slack: 'on' })
    run({ slack: 'on' })
    expect([...slackWeb.channels.keys()]).toEqual([...WEB_CHANNELS.map(c => c.id), 'C0PROA0001', 'C0PROA0002', 'C0PROA0003', 'C0PROA0004', 'G0PROA0001', 'C0PROA0005'])
    expect(EXTRA_SLACK_CHANNELS).toHaveLength(6)
    expect(SLACK_MESSAGES.length - base).toBe(9)
    run({ slack: 'off' })
    expect([...slackWeb.channels.keys()]).toEqual(WEB_CHANNELS.map(c => c.id))
    expect(EXTRA_SLACK_CHANNELS).toEqual([])
    expect(SLACK_MESSAGES).toHaveLength(base)
  })

  it('turnPrivate makes launch-room private on both fakes, and only that channel', () => {
    run({ slack: 'on' })
    expect(run({ turnPrivate: true })).toMatchObject({ ok: true, value: { launchRoomPrivate: true } })
    expect(slackWeb.channels.get('C0PROA0004')!.is_private).toBe(true)
    expect(EXTRA_SLACK_CHANNELS.find(c => c.id === 'C0PROA0004')!.private).toBe(true)
    expect([...slackWeb.channels.values()].filter(c => c.id.startsWith('C0PROA') || c.id.startsWith('G0PROA')).filter(c => c.is_private).map(c => c.id).sort()).toEqual(['C0PROA0004', 'G0PROA0001'])
    // Off and on again: fresh channels, public again.
    run({ slack: 'off' })
    run({ slack: 'on' })
    expect(slackWeb.channels.get('C0PROA0004')!.is_private).toBe(false)
  })

  it('turnPrivate with the channels off is refused, and so is the same call asking them off, with nothing applied', () => {
    expect(run({ turnPrivate: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(run({ shopifyStep: 2, slack: 'off', turnPrivate: true })).toMatchObject({ ok: false, error: { code: 'invalid_args' } })
    expect(proactiveShop.step).toBe(0)
    expect(run({ shopifyStep: 2, slack: 'on', turnPrivate: true })).toMatchObject({ ok: true, value: { shopifyStep: 2, launchRoomPrivate: true } })
  })

  it('a step it does not have, an unknown field or a bad type is refused by its schema', () => {
    for (const bad of [{ shopifyStep: 3 }, { shopifyStep: -1 }, { shopifyStep: 1.5 }, { slack: 'maybe' }, { turnPrivate: false }, { extra: 1 }]) {
      expect(() => run(bad), JSON.stringify(bad)).toThrow('schema')
    }
  })

  it('nowMs re-anchors the store to the brand\'s clock (12, 9, 5 hold), and reset re-anchors it to the real clock', () => {
    const at = Date.now() + 3 * DAY
    expect(run({ shopifyStep: 2, nowMs: at })).toMatchObject({ ok: true, value: { shopifyStep: 2, anchorMs: at } })
    expect(daysOfStock(proactiveShop.dataset(), LOW_SKU, at)).toBe(5)
    run({ shopifyStep: 0, nowMs: at - 6 * DAY })
    expect(daysOfStock(proactiveShop.dataset(), LOW_SKU, at - 6 * DAY)).toBe(12)
    proactiveOp.reset!(new MemKv())
    expect(Math.abs(proactiveShop.anchorMs! - Date.now())).toBeLessThan(5_000)
    expect(daysOfStock(proactiveShop.dataset(), LOW_SKU, Date.now())).toBe(12)
  })

  it('a nowMs that is not a whole instant is refused by the schema', () => {
    for (const bad of [{ nowMs: -1 }, { nowMs: 1.5 }, { nowMs: '5' }, { nowMs: 8_640_000_000_000_001 }]) expect(() => run(bad), JSON.stringify(bad)).toThrow('schema')
  })

  it('reset (the hook\'s) steps the store back to 0 and takes the channels away', () => {
    run({ shopifyStep: 2, slack: 'on', turnPrivate: true })
    proactiveOp.reset!(new MemKv())
    expect(proactiveShop.step).toBe(0)
    expect(EXTRA_SLACK_CHANNELS).toEqual([])
    expect(slackWeb.channels.has('C0PROA0001')).toBe(false)
    expect(run({})).toMatchObject({ ok: true, value: { shopifyStep: 0, slack: false, launchRoomPrivate: null } })
  })
})

describe('no npm import in the fixture folders (failure 6)', () => {
  const root = fileURLToPath(new URL('../../test/upstreams/', import.meta.url).href)
  const list = (dir: string): string[] => readdirSync(dir).flatMap(f => (statSync(join(dir, f)).isDirectory() ? list(join(dir, f)) : f.endsWith('.ts') && !f.endsWith('.test.ts') ? [join(dir, f)] : []))
  const files = [...list(join(root, 'shopify/datasets/proactive')), join(root, 'slack/proactive.ts'), join(root, 'slack/server.ts')]

  it('finds the files it scans (the control)', () => {
    expect(files.map(f => f.slice(root.length)).sort()).toEqual([
      'shopify/datasets/proactive/dataset.ts', 'shopify/datasets/proactive/ids.ts', 'shopify/datasets/proactive/upstream.ts',
      'shopify/datasets/proactive/write-orders.ts', 'slack/proactive.ts', 'slack/server.ts',
    ])
  })

  it('every import and export-from is relative (the files they reach by relative path are the hub\'s or the other fixtures\')', () => {
    for (const f of files) {
      const text = readFileSync(f, 'utf8')
      const specs = [...text.matchAll(/^\s*(?:import|export)\b[^'"]*?from\s+['"]([^'"]+)['"]/gm)].map(m => m[1]!)
      const dynamic = [...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]/g)].map(m => m[1]!)
      for (const s of [...specs, ...dynamic]) expect(s.startsWith('./') || s.startsWith('../'), `${f}: ${s}`).toBe(true)
    }
  })
})
