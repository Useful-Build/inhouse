// An order marked shipped and a shipment's tracking added or fixed, through the shared write core against the fake write
// upstream. Ways it can go wrong, written first:
// - what a fulfillment service ships is marked shipped or re-tracked by us, or its refusal reads as a crash;
// - an order already shipped is shipped again, or a lost answer is settled by sending again;
// - Shopify emails the customer when nobody asked for it;
// - parts at two locations go out as one shipment, or a held part is shipped;
// - tracking lands on another shipment than the one meant, or wipes a shipment's several numbers;
// - a store without the permission isn't told which one is missing;
// - an answer that doesn't show the change reads as done.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WriteResult } from '../index/contract'
import { START_MS } from '../signin/testing/kit'
import { SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP, type FakePart } from '../../test/upstreams/shopify/write/server'
import { missingScopeOf } from '../../shared/missing-scope'
import { settingRefusalOf } from '../../shared/setting-refusal'

const ORDER = (n: number) => `gid://shopify/Order/${n}`
const PART = (n: number) => `gid://shopify/FulfillmentOrder/${n}`
const SHIPMENT = (n: number) => `gid://shopify/Fulfillment/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }
const MERCHANT = 'write_merchant_managed_fulfillment_orders'
const THIRD_PARTY = 'write_third_party_fulfillment_orders'
const TRACKING = { number: 'TRK-NEW-2', company: 'Parcel Co', url: 'https://track.example/TRK-NEW-2' }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

/** The fake's orders: 9001 is one part of ours, 9002 one of ours and one a service ships, 9003 has shipped (TRK-OLD-1), 9005 is on hold. */
function world(...optional: string[]) {
  const fake = createShopifyWriteUpstream()
  if (optional.length > 0) fake.scope = [...SHOPIFY_WRITE_SCOPES, ...optional.filter(s => s !== 'none')]
  const core = writeCore(fake)
  const run = (operation: string, args: unknown) => core.run({ operation, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const ship = (n: number, more: object = {}) => run('shopify.fulfillment.create', { orderId: ORDER(n), ...more })
  const track = (n: number, more: object = { tracking: TRACKING, replaces: 'TRK-OLD-1' }) => run('shopify.fulfillment.update_tracking', { orderId: ORDER(n), ...more })
  const parts = (n: number) => fake.parts.filter(p => p.orderId === ORDER(n))
  const shipments = (n: number) => fake.shipments.filter(s => s.orderId === ORDER(n))
  /** Order 9003's one shipment. */
  const sent = () => shipments(9003)[0]!
  /** The store runs the next write, and its answer never arrives. */
  const loseAnswer = () => {
    const inner = fake.fetch
    fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes('mutation Fulfillment')
      const r = await inner(q)
      if (!isWrite) return r
      fake.fetch = inner
      return new Response('', { status: 502 })
    }
  }
  /** Changes the next write's answer after the fake ran it. */
  const answer = (change: (data: Record<string, unknown>) => void) => {
    const inner = fake.fetch
    fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes('mutation Fulfillment')
      const r = await inner(q)
      if (!isWrite) return r
      const body = await r.json() as { data: Record<string, unknown> }
      change(body.data)
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
  }
  return { fake, run, ship, track, parts, shipments, sent, loseAnswer, answer }
}
const refusal = (r: WriteResult) => {
  expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
  return settingRefusalOf(errorOf(r).code, errorOf(r).message)
}
/** A part a fulfillment service ships, as the fake keeps it. */
const service = (id: number, order: number, request?: FakePart['request']): FakePart => ({ id: PART(id), orderId: ORDER(order), shipper: 'third_party', status: 'OPEN', units: 2, holds: [], ...(request ? { request } : {}) })

describe('marking an order shipped', () => {
  it('ships every part of ours in full as one shipment, with no tracking and no email unless asked', async () => {
    const w = world()
    expect(await w.ship(9001)).toEqual({ ok: true, value: { ref: 'order 9001 marked shipped (fulfillment 4001), no tracking' } })
    expect(w.fake.writes[0]!.variables).toEqual({ fulfillment: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: PART(1001) }], notifyCustomer: false } })
    expect(w.parts(9001)[0]).toMatchObject({ status: 'CLOSED', units: 0 })
    expect(w.shipments(9001)).toEqual([{ id: SHIPMENT(4001), orderId: ORDER(9001), parts: [PART(1001)], status: 'SUCCESS', tracking: [], emailed: false }])
  })

  it('sends the tracking it was given: the number, and the carrier and link only when named', async () => {
    const w = world()
    expect(await w.ship(9001, { tracking: TRACKING })).toEqual({ ok: true, value: { ref: 'order 9001 marked shipped (fulfillment 4001), tracking TRK-NEW-2 (Parcel Co)' } })
    expect((w.fake.writes[0]!.variables.fulfillment as { trackingInfo: unknown }).trackingInfo).toEqual(TRACKING)
    const bare = world()
    expect(await bare.ship(9001, { tracking: { number: 'TRK5' } })).toEqual({ ok: true, value: { ref: 'order 9001 marked shipped (fulfillment 4001), tracking TRK5' } })
    expect((bare.fake.writes[0]!.variables.fulfillment as { trackingInfo: unknown }).trackingInfo).toEqual({ number: 'TRK5' })
  })

  it('emails the customer only when the arguments say so, and the result says it was asked', async () => {
    const w = world()
    expect(await w.ship(9001, { notifyCustomer: true })).toEqual({ ok: true, value: { ref: 'order 9001 marked shipped (fulfillment 4001), no tracking, Shopify was asked to email the customer' } })
    expect((w.fake.writes[0]!.variables.fulfillment as { notifyCustomer: boolean }).notifyCustomer).toBe(true)
    expect(w.shipments(9001)[0]!.emailed).toBe(true)
  })

  it.each([
    ['shown', [MERCHANT, THIRD_PARTY]],
    ['hidden by a missing permission', [MERCHANT]],
  ])('an order partly a fulfillment service\'s (%s): ours ships, theirs is left alone, and the result says part is still to ship', async (_, scopes) => {
    const w = world(...scopes)
    expect(await w.ship(9002)).toEqual({ ok: true, value: { ref: 'order 9002 marked shipped (fulfillment 4001), no tracking, part of the order is still to ship' } })
    expect(w.fake.writes[0]!.variables).toEqual({ fulfillment: { lineItemsByFulfillmentOrder: [{ fulfillmentOrderId: PART(1002) }], notifyCustomer: false } })
    expect(w.parts(9002).map(p => p.status)).toEqual(['CLOSED', 'OPEN'])
  })

  it('two parts of ours at one location go out as one shipment', async () => {
    const w = world()
    w.fake.parts.push({ ...structuredClone(w.parts(9001)[0]!), id: PART(1091) })
    expect(await w.ship(9001)).toMatchObject({ ok: true })
    expect(w.fake.writes).toHaveLength(1)
    expect(w.shipments(9001)[0]!.parts).toEqual([PART(1001), PART(1091)])
  })

  it('parts of ours at two locations are refused by name, and nothing is sent', async () => {
    const w = world()
    w.fake.parts.push({ ...structuredClone(w.parts(9001)[0]!), id: PART(1091), location: 'gid://shopify/Location/602' })
    expect(refusal(await w.ship(9001))).toBe('several_locations')
    expect(w.fake.writes).toEqual([])
  })

  it('an order already shipped, one on hold and one with nothing ever to ship are each refused by name', async () => {
    const w = world()
    expect(refusal(await w.ship(9003))).toBe('already')
    expect(refusal(await w.ship(9005))).toBe('cannot_ship')
    w.fake.shipments = []
    expect(refusal(await w.ship(9003))).toBe('nothing_to_ship')
    expect(w.fake.writes).toEqual([])
  })

  it('a tracking number a shipment of the order already has is refused as already done, even with parts left', async () => {
    const w = world()
    w.fake.shipments.push({ id: SHIPMENT(4090), orderId: ORDER(9001), parts: [PART(1090)], status: 'SUCCESS', tracking: [{ company: null, number: 'TRK-NEW-2', url: null }], emailed: false })
    expect(refusal(await w.ship(9001, { tracking: TRACKING }))).toBe('already')
    expect(w.fake.writes).toEqual([])
  })

  it('an order already shipped without the number asked for isn\'t called done: the number and its email would be lost', async () => {
    const w = world()
    // Shipped with another number, then with none: either way no shipment has the one asked for.
    expect(refusal(await w.ship(9003, { tracking: TRACKING, notifyCustomer: true }))).toBe('shipped_without_tracking')
    w.sent().tracking = []
    expect(refusal(await w.ship(9003, { tracking: TRACKING }))).toBe('shipped_without_tracking')
    // With no number asked for there's nothing to lose: it is as the card wanted it.
    expect(refusal(await w.ship(9003))).toBe('already')
    expect(w.fake.writes).toEqual([])
  })

  it('a shipment with tracking whose answer got lost still settles as done: its number is on the shipment', async () => {
    const w = world()
    w.loseAnswer()
    expect(await w.ship(9001, { tracking: TRACKING })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refusal(await w.ship(9001, { tracking: TRACKING }))).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('a held part of ours beside an open one: the open one ships and the result says part is still to ship', async () => {
    const w = world()
    w.fake.parts.push({ ...structuredClone(w.parts(9001)[0]!), id: PART(1091), status: 'ON_HOLD', holds: [{ id: 'gid://shopify/FulfillmentHold/77', handle: '', ours: false }] })
    expect(await w.ship(9001)).toEqual({ ok: true, value: { ref: 'order 9001 marked shipped (fulfillment 4001), no tracking, part of the order is still to ship' } })
    expect(w.parts(9001).map(p => p.status)).toEqual(['CLOSED', 'ON_HOLD'])
  })
})

describe('what a fulfillment service ships', () => {
  it.each<[string, string[], FakePart['request']]>([
    ['never requested, shown', [MERCHANT, THIRD_PARTY], undefined],
    ['requested of the service', [MERCHANT, THIRD_PARTY], 'SUBMITTED'],
    ['accepted by the service', [MERCHANT, THIRD_PARTY], 'ACCEPTED'],
    ['hidden by a missing permission', [MERCHANT], undefined],
  ])('an order wholly theirs (%s) is refused by name, never sent and never a crash', async (_, scopes, request) => {
    const w = world(...scopes)
    w.fake.parts.push(service(1080, 9080, request))
    expect(refusal(await w.ship(9080))).toBe('third_party_ships')
    expect(refusal(await w.ship(9080, { tracking: TRACKING, notifyCustomer: true }))).toBe('third_party_ships')
    expect(w.fake.writes).toEqual([])
    expect(w.parts(9080)[0]).toMatchObject({ status: 'OPEN', units: 2 })
  })

  it('a service\'s part beside a held one of ours is the held one\'s refusal: ours is what could ship', async () => {
    const w = world()
    w.parts(9002)[0]!.status = 'ON_HOLD'
    expect(refusal(await w.ship(9002))).toBe('cannot_ship')
  })

  it.each([
    ['shown', [MERCHANT, THIRD_PARTY]],
    ['hidden by a missing permission', [MERCHANT]],
  ])('tracking on a shipment the service made (%s) is refused by name', async (_, scopes) => {
    const w = world(...scopes)
    w.fake.parts.push({ ...service(1080, 9080, 'ACCEPTED'), status: 'CLOSED', units: 0 })
    w.fake.shipments.push({ id: SHIPMENT(4080), orderId: ORDER(9080), parts: [PART(1080)], status: 'SUCCESS', tracking: [], emailed: false })
    expect(refusal(await w.track(9080, { tracking: TRACKING }))).toBe('third_party_ships')
    expect(w.fake.writes).toEqual([])
  })
})

describe('an unclear send is settled by a read', () => {
  it('a shipment whose answer got lost: the next try finds it shipped and sends nothing', async () => {
    const w = world()
    w.loseAnswer()
    expect(await w.ship(9001, { tracking: TRACKING })).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refusal(await w.ship(9001, { tracking: TRACKING }))).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
    expect(w.shipments(9001)).toHaveLength(1)
  })

  it.each([
    ['shown', [MERCHANT, THIRD_PARTY]],
    ['hidden by a missing permission', [MERCHANT]],
  ])('the same with no tracking on an order partly a service\'s (%s): our own shipment is what the next try reads, never the service\'s refusal', async (_, scopes) => {
    const w = world(...scopes)
    w.loseAnswer()
    expect(await w.ship(9002)).toMatchObject({ ok: false, sent: 'unknown' })
    expect(refusal(await w.ship(9002))).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('a send that timed out before the store ran it is unclear, and the next try ships it once', async () => {
    const fake = createShopifyWriteUpstream()
    const core = writeCore(fake, { writeTimeoutMs: 30 })
    const ship = () => core.run({ operation: 'shopify.fulfillment.create', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args: { orderId: ORDER(9001) } })
    fake.faults['shopify.fulfillment.create'] = 'timeout'
    expect(await ship()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    delete fake.faults['shopify.fulfillment.create']
    expect(await ship()).toMatchObject({ ok: true })
    expect(fake.shipments.filter(s => s.orderId === ORDER(9001))).toHaveLength(1)
  })

  it('tracking whose answer got lost: the next try finds it set and sends nothing', async () => {
    const w = world()
    w.loseAnswer()
    expect(await w.track(9003)).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refusal(await w.track(9003))).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
  })

  it.each([
    ['a shipment that didn\'t succeed', 'shopify.fulfillment.create', (d: Record<string, unknown>) => { (d.fulfillmentCreate as { fulfillment: { status: string } }).fulfillment.status = 'ERROR' }],
    ['no shipment and no error', 'shopify.fulfillment.create', (d: Record<string, unknown>) => { d.fulfillmentCreate = { fulfillment: null, userErrors: [] } }],
    ['tracking without the new number', 'shopify.fulfillment.update_tracking', (d: Record<string, unknown>) => { (d.fulfillmentTrackingInfoUpdate as { fulfillment: { trackingInfo: unknown[] } }).fulfillment.trackingInfo = [{ number: 'TRK-OLD-1' }] }],
    ['another shipment', 'shopify.fulfillment.update_tracking', (d: Record<string, unknown>) => { (d.fulfillmentTrackingInfoUpdate as { fulfillment: { id: string } }).fulfillment.id = SHIPMENT(1) }],
  ])('an answer with %s isn\'t done: unclear, never ok', async (_, operation, change) => {
    const w = world()
    w.answer(change)
    const r = operation === 'shopify.fulfillment.create' ? await w.ship(9001) : await w.track(9003)
    expect(r).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })
})

describe('adding or fixing tracking', () => {
  it('replaces the number it names on that shipment, tells no one, and says what it was', async () => {
    const w = world()
    expect(await w.track(9003)).toEqual({ ok: true, value: { ref: 'order 9003 tracking set to TRK-NEW-2 (Parcel Co) (fulfillment 4000), was TRK-OLD-1' } })
    expect(w.fake.writes[0]!.variables).toEqual({ fulfillmentId: SHIPMENT(4000), trackingInfoInput: TRACKING, notifyCustomer: false })
    expect(w.sent()).toMatchObject({ tracking: [TRACKING], emailed: false })
  })

  it('adds tracking to the one shipment that has none', async () => {
    const w = world()
    w.sent().tracking = []
    expect(await w.track(9003, { tracking: { number: 'TRK5' } })).toEqual({ ok: true, value: { ref: 'order 9003 tracking set to TRK5 (fulfillment 4000)' } })
    expect(w.fake.writes[0]!.variables).toEqual({ fulfillmentId: SHIPMENT(4000), trackingInfoInput: { number: 'TRK5' }, notifyCustomer: false })
  })

  it('emails the customer only when the arguments say so', async () => {
    const w = world()
    expect(await w.track(9003, { tracking: TRACKING, replaces: 'TRK-OLD-1', notifyCustomer: true })).toMatchObject({ ok: true, value: { ref: 'order 9003 tracking set to TRK-NEW-2 (Parcel Co) (fulfillment 4000), was TRK-OLD-1, Shopify was asked to email the customer' } })
    expect(w.fake.writes[0]!.variables.notifyCustomer).toBe(true)
    expect(w.sent().emailed).toBe(true)
  })

  it('tracking the shipment already has is refused as already done; the same number with another carrier is a fix', async () => {
    const w = world()
    expect(refusal(await w.track(9003, { tracking: { number: 'TRK-OLD-1' } }))).toBe('already')
    expect(refusal(await w.track(9003, { tracking: { number: 'TRK-OLD-1', company: 'Parcel Co' } }))).toBe('already')
    expect(w.fake.writes).toEqual([])
    expect(await w.track(9003, { tracking: { number: 'TRK-OLD-1', company: 'Other Post' } })).toMatchObject({ ok: true })
    expect(w.sent().tracking).toEqual([{ number: 'TRK-OLD-1', company: 'Other Post', url: null }])
  })

  it('the new number on another shipment of the order doesn\'t make this one done: the shipment named is the one fixed', async () => {
    const w = world()
    w.fake.shipments.push({ ...structuredClone(w.sent()), id: SHIPMENT(4090), tracking: [{ company: null, number: 'TRK-WRONG', url: null }] })
    const same = { number: 'TRK-OLD-1', company: 'Parcel Co' }
    expect(await w.track(9003, { tracking: same, replaces: 'TRK-WRONG' })).toMatchObject({ ok: true })
    expect(w.fake.writes[0]!.variables).toMatchObject({ fulfillmentId: SHIPMENT(4090), trackingInfoInput: same })
    expect(w.shipments(9003).map(s => s.tracking.map(t => t.number))).toEqual([['TRK-OLD-1'], ['TRK-OLD-1']])
    // Asked again, the number to replace is gone and the new one is there: done, and nothing more is sent.
    expect(refusal(await w.track(9003, { tracking: same, replaces: 'TRK-WRONG' }))).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('an order with no shipment, a number to replace that no shipment has, and a new number with nothing named to replace are each refused by name', async () => {
    const w = world()
    expect(refusal(await w.track(9001, { tracking: TRACKING }))).toBe('not_shipped')
    expect(refusal(await w.track(9003, { tracking: TRACKING, replaces: 'TRK-OTHER' }))).toBe('tracking_not_found')
    expect(refusal(await w.track(9003, { tracking: TRACKING }))).toBe('which_tracking')
    w.sent().status = 'CANCELLED'
    expect(refusal(await w.track(9003))).toBe('not_shipped')
    expect(w.fake.writes).toEqual([])
  })

  it('two shipments that could be meant, or one holding several numbers, are refused: one new number would wipe them', async () => {
    const two = world()
    two.sent().tracking = []
    two.fake.shipments.push({ ...structuredClone(two.sent()), id: SHIPMENT(4090) })
    expect(refusal(await two.track(9003, { tracking: TRACKING }))).toBe('which_tracking')
    const packages = world()
    packages.sent().tracking.push({ company: null, number: 'TRK-OLD-2', url: null })
    expect(refusal(await packages.track(9003))).toBe('which_tracking')
    expect([...two.fake.writes, ...packages.fake.writes]).toEqual([])
  })

  it('refuses every argument outside the shape before any request', async () => {
    const w = world()
    for (const tracking of [
      {}, { number: '' }, { number: 'TRK 5' }, { number: 'x'.repeat(65) }, { number: '-TRK' }, { number: 'TRK5', company: '' }, { number: 'TRK5', company: ' Post' },
      { number: 'TRK5', url: 'http://track.example/TRK5' }, { number: 'TRK5', url: 'https://' }, { number: 'TRK5', url: 'https://track.example/a b' }, { number: 'TRK5', numbers: ['A', 'B'] },
    ]) {
      expect(await w.ship(9001, { tracking }), JSON.stringify(tracking)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
      expect(await w.track(9003, { tracking }), JSON.stringify(tracking)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    for (const more of [{ notifyCustomer: 'yes' }, { fulfillmentId: SHIPMENT(4000) }, { lineItems: [] }, { locationId: 'gid://shopify/Location/601' }]) {
      expect(await w.ship(9001, more), JSON.stringify(more)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
      expect(await w.track(9003, { tracking: TRACKING, ...more }), JSON.stringify(more)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(await w.track(9003, {})).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(await w.track(9003, { tracking: TRACKING, replaces: '' })).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })
})

describe('a store that can\'t reach the order\'s shipping', () => {
  it.each([
    ['no fulfillment permission', ['none']],
    ['only the fulfillment services\' permission', [THIRD_PARTY]],
    ['only the read', ['read_merchant_managed_fulfillment_orders']],
  ])('with %s, both changes name the missing permission and ask the store for nothing more', async (_, scopes) => {
    const w = world(...scopes)
    for (const r of [await w.ship(9001), await w.track(9003)]) {
      expect(r).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
      expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe(MERCHANT)
    }
    expect(w.fake.writes).toEqual([])
    expect(w.fake.reads).toEqual([])
  })

  it('an order the store doesn\'t show may be too old for the write app, and only while it can\'t reach old orders', async () => {
    const limited = world(MERCHANT)
    expect(refusal(await limited.ship(9999))).toBe('order_out_of_reach')
    expect(refusal(await limited.track(9999))).toBe('order_out_of_reach')
    const whole = world(MERCHANT, 'read_all_orders')
    expect(refusal(await whole.ship(9999))).toBeNull()
    expect(refusal(await whole.track(9999))).toBeNull()
  })

  it('more parts than a page, or a full list of shipments, stop the send with the step named', async () => {
    const w = world()
    const inner = w.fake.fetch
    type Order = { fulfillmentOrders?: { pageInfo: { hasNextPage: boolean } }; fulfillments: unknown[] }
    const cut = (change: (order: Order) => void) => {
      w.fake.fetch = async q => {
        const r = await inner(q)
        if (!new URL(q.url).pathname.endsWith('/graphql.json')) return r
        const body = await r.json() as { data: { order?: Order } }
        if (body.data.order) change(body.data.order)
        return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
      }
    }
    cut(o => { o.fulfillmentOrders!.pageInfo.hasNextPage = true })
    expect(await w.ship(9001)).toMatchObject({ ok: false, error: { step: 'lookup more_parts' }, sent: 'no' })
    cut(o => { o.fulfillments = Array.from({ length: 20 }, () => structuredClone(o.fulfillments[0])) })
    expect(await w.track(9003)).toMatchObject({ ok: false, error: { step: 'lookup more_shipments' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })
})
