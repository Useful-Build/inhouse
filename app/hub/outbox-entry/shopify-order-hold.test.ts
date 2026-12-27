// Hold an order and release our hold, through the shared write core against the fake write upstream.
// Ways it can go wrong, written first:
// - part of an order is held and it reads as done: a part refused, on its way out, or hidden by a missing permission;
// - a store with one of the two permissions can hold nothing, or isn't told which one is missing;
// - a release takes off a hold a person or another app placed, or every hold because none was named;
// - an order already on hold or shipped is sent anyway, or its refusal reads as something else;
// - a hold that's only another app's reads as ours, or an order that partly shipped reads as none of it gone;
// - a field the store won't let us read stops every hold, or one that only adds words does;
// - a failed lookup doesn't say where it failed;
// - someone is notified.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { WriteResult } from '../index/contract'
import { START_MS } from '../signin/testing/kit'
import { hubError, lookupError } from '../index/errors'
import { orderHold } from '../packs/ecommerce-shopify/write/ops/order-hold'
import { SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP, withFieldScopes } from '../../test/upstreams/shopify/write/server'
import { missingScopeOf } from '../../shared/missing-scope'
import { orderPartOf, PART_ALREADY_SHIPPED, REF_MAX } from '../../shared/order-part'
import { settingRefusalOf } from '../../shared/setting-refusal'

const ORDER = (n: number) => `gid://shopify/Order/${n}`
const HOLD = (n: number) => `gid://shopify/FulfillmentHold/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }
const MERCHANT = 'write_merchant_managed_fulfillment_orders'
const THIRD_PARTY = 'write_third_party_fulfillment_orders'

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(...optional: string[]) {
  const fake = createShopifyWriteUpstream()
  if (optional.length > 0) fake.scope = [...SHOPIFY_WRITE_SCOPES, ...optional]
  let core = writeCore(fake)
  /** The next call asks Shopify for a new token, as it does once the old one expired. */
  const regrant = () => { core = writeCore(fake) }
  const run = (operation: string, args: unknown) => core.run({ operation, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const hold = (n: number, reason = 'oversold') => run('shopify.order.hold', { orderId: ORDER(n), reason })
  const release = (n: number) => run('shopify.order.release_hold', { orderId: ORDER(n) })
  const parts = (n: number) => fake.parts.filter(p => p.orderId === ORDER(n))
  /** Changes the write's answer after the fake ran it. */
  const answer = (change: (data: Record<string, unknown>) => void) => {
    const inner = fake.fetch
    fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes('mutation Order')
      const r = await inner(q)
      if (!isWrite) return r
      const body = await r.json() as { data: Record<string, unknown> }
      change(body.data)
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
  }
  return { fake, regrant, hold, release, parts, answer }
}
const refusal = (r: WriteResult) => {
  expect(r).toMatchObject({ ok: false, sent: 'no' })
  return settingRefusalOf(errorOf(r).code, errorOf(r).message)
}
const part = (r: WriteResult) => {
  expect(r).toMatchObject({ ok: false, sent: 'unknown' })
  return orderPartOf(errorOf(r).code, errorOf(r).message)
}

describe('holding an order', () => {
  it('holds every part, tells no one, says why in Shopify and records the hold ids', async () => {
    const w = world()
    expect(await w.hold(9002, 'fraud_warning')).toEqual({ ok: true, value: { ref: 'order 9002 put on hold (holds 501, 502)' } })
    expect(w.parts(9002).map(p => p.status)).toEqual(['ON_HOLD', 'ON_HOLD'])
    expect(w.fake.writes).toHaveLength(1)
    expect(w.fake.writes[0]!.variables.hold).toEqual({ reason: 'HIGH_RISK_OF_FRAUD', reasonNotes: 'Held by Inhouse: fraud warning', handle: 'inhouse', notifyMerchant: false })
  })

  it('holds the open part when another already is, and says so', async () => {
    const w = world()
    Object.assign(w.parts(9002)[1]!, { status: 'ON_HOLD', holds: [{ id: HOLD(77), handle: '', ours: false }] })
    expect(part(await w.hold(9002))).toEqual({ did: 'held', holds: ['501'], others: true })
    expect(w.parts(9002)[1]!.holds).toHaveLength(1)
  })

  it('refuses an order already on hold, one with nothing left to ship, one on its way out and one that is gone; sends nothing', async () => {
    const w = world()
    w.parts(9001)[0]!.status = 'IN_PROGRESS'
    expect(refusal(await w.hold(9005))).toBe('already_held')
    expect(refusal(await w.hold(9003))).toBe('nothing_to_hold')
    expect(refusal(await w.hold(9001))).toBe('cannot_hold')
    expect(refusal(await w.hold(9999))).toBeNull()
    expect(w.fake.writes).toEqual([])
  })
})

describe('a hold that isn\'t ours, and a part that already left', () => {
  const theirs = { id: HOLD(77), handle: 'inhouse', ours: false }

  it('every part on hold by someone else only: refused as held elsewhere, never as already held, and nothing is sent', async () => {
    const w = world()
    w.parts(9005)[0]!.holds = [theirs]
    expect(refusal(await w.hold(9005))).toBe('held_elsewhere')
    expect(w.fake.writes).toEqual([])
  })

  it('one part ours and one only theirs: the same', async () => {
    const w = world()
    Object.assign(w.parts(9002)[0]!, { status: 'ON_HOLD', holds: [{ id: HOLD(500), handle: 'inhouse', ours: true }] })
    Object.assign(w.parts(9002)[1]!, { status: 'ON_HOLD', holds: [theirs] })
    expect(refusal(await w.hold(9002))).toBe('held_elsewhere')
    w.parts(9002)[1]!.holds.push({ id: HOLD(501), handle: 'inhouse', ours: true })
    expect(refusal(await w.hold(9002))).toBe('already_held')
    expect(w.fake.writes).toEqual([])
  })

  it('a partly-done hold still says a part had shipped, and names what hides the rest', async () => {
    const w = world(MERCHANT)
    w.parts(9002)[1]!.status = 'CLOSED'
    w.fake.parts.push({ ...structuredClone(w.parts(9002)[0]!), id: 'gid://shopify/FulfillmentOrder/1090', status: 'IN_PROGRESS' })
    expect(part(await w.hold(9002))).toMatchObject({ did: 'held', holds: ['501'], shipped: true })
  })

  it('keeps every id it lists whole at the largest case: ten parts, both notes, the longest ids', async () => {
    const w = world()
    const one = w.parts(9002)[0]!
    const more = Array.from({ length: 8 }, (_, n) => ({ ...structuredClone(one), id: `gid://shopify/FulfillmentOrder/${2000 + n}` }))
    Object.assign(w.parts(9002)[1]!, { status: 'CLOSED' })
    Object.assign(more[0]!, { status: 'ON_HOLD', holds: [{ id: HOLD(500), handle: 'inhouse', ours: true }] })
    w.fake.parts.push(...more)
    const long = (n: number) => `1234567890123456${String(n).padStart(4, '0')}`
    w.answer(data => {
      for (const [key, root] of Object.entries(data)) (root as { fulfillmentHold: { id: string } }).fulfillmentHold.id = `gid://shopify/FulfillmentHold/${long(Number(key.slice(1)))}`
    })
    const r = await w.hold(9002)
    const ref = r.ok ? r.value.ref : ''
    expect(ref.length).toBeLessThanOrEqual(REF_MAX)
    expect(ref).toContain(`part of it already was, ${PART_ALREADY_SHIPPED} (holds ${long(0)}, `)
    expect(ref).toMatch(/\(holds \d{20}(, \d{20})* and \d more\)$/)
  })

  it('a hold on an order with a part already gone says so', async () => {
    const w = world()
    w.parts(9002)[0]!.status = 'CLOSED'
    expect(await w.hold(9002)).toEqual({ ok: true, value: { ref: `order 9002 put on hold, ${PART_ALREADY_SHIPPED} (hold 501)` } })
  })
})

describe('part of an order never reads as done', () => {
  it('a part Shopify offers no hold for: the rest is held, and a person checks', async () => {
    const w = world()
    w.parts(9002)[1]!.status = 'IN_PROGRESS'
    expect(part(await w.hold(9002))).toEqual({ did: 'held', holds: ['501'] })
  })

  it.each([
    ['refused', { fulfillmentHold: null, userErrors: [{ field: null, message: 'x' }] }],
    ['missing', undefined],
    ['a hold another app placed', { fulfillmentHold: { id: HOLD(9), heldByRequestingApp: false }, userErrors: [] }],
  ])('one part answered %s', async (_, p1) => {
    const w = world()
    w.answer(data => { data.p1 = p1 })
    expect(part(await w.hold(9002))).toEqual({ did: 'held', holds: ['501'] })
  })

  it('no part clearly held is unclear, and every part refused is a refusal', async () => {
    const no = { fulfillmentHold: null, userErrors: [{ field: null, message: 'x' }] }
    for (const [p1, sent] of [[null, 'unknown'], [no, 'no']] as const) {
      const w = world()
      w.answer(data => { data.p0 = no; data.p1 = p1 })
      const r = await w.hold(9002)
      expect(r).toMatchObject({ ok: false, sent })
      expect(orderPartOf(errorOf(r).code, errorOf(r).message)).toBeNull()
    }
  })
})

describe('a store with only some of the permissions', () => {
  it.each([[MERCHANT, THIRD_PARTY], [THIRD_PARTY, MERCHANT]])('with %s it holds the part it can and names %s', async (has, lacks) => {
    const w = world(has)
    expect(part(await w.hold(9002))).toEqual({ did: 'held', holds: ['501'], missingScope: lacks })
    expect(w.parts(9002).map(p => p.status).sort()).toEqual(['ON_HOLD', 'OPEN'])
  })

  it('an order wholly under the permission it has is simply held and released', async () => {
    const w = world(MERCHANT)
    expect(await w.hold(9001)).toMatchObject({ ok: true })
    expect(await w.release(9001)).toMatchObject({ ok: true })
  })

  it('an order wholly under the one it lacks is refused by name, never as shipped', async () => {
    const w = world(THIRD_PARTY)
    const r = await w.hold(9001)
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe(MERCHANT)
    expect(refusal(await w.hold(9003))).toBe('nothing_to_hold')
  })

  // The read of the other permission shows its part, and nothing the store lets us read says which part that is.
  it.each([
    [MERCHANT, THIRD_PARTY], [THIRD_PARTY, MERCHANT],
  ])('with %s and only the read of %s, no part is sent and the refusal names the permission', async (has, lacks) => {
    const w = world(has, lacks.replace('write_', 'read_'))
    const r = await w.hold(9002)
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe(lacks)
    expect(refusal(await w.hold(9005))).toBe('already_held')
    expect(refusal(await w.hold(9003))).toBe('nothing_to_hold')
    // Our hold already on the part it may write to: the other is refused by the permission's name, never as already on hold.
    Object.assign(w.parts(9002)[has === MERCHANT ? 0 : 1]!, { status: 'ON_HOLD', holds: [{ id: HOLD(500), handle: 'inhouse', ours: true }] })
    const again = await w.hold(9002)
    expect(missingScopeOf(errorOf(again).code, errorOf(again).message)).toBe(lacks)
    expect(w.fake.writes).toEqual([])
  })

  it('a visible part whose shipper can\'t be told is left alone while a permission is missing', async () => {
    // The order's only part is one this grant could write to, but the answer doesn't say so.
    const w = world(MERCHANT, 'read_third_party_fulfillment_orders')
    const r = await w.hold(9001)
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe(THIRD_PARTY)
    expect(w.fake.writes).toEqual([])
    w.fake.scope.push(THIRD_PARTY)
    expect(await w.hold(9001)).toMatchObject({ ok: true })
  })

  it('with neither, nothing is asked of the store', async () => {
    const w = world('write_products')
    for (const r of [await w.hold(9001), await w.release(9005)]) expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe(MERCHANT)
    expect(w.fake.reads).toEqual([])
  })

  it('a permission an Admin adds counts at once, and the rest is then held', async () => {
    const w = world(MERCHANT)
    expect(part(await w.hold(9002))?.missingScope).toBe(THIRD_PARTY)
    w.fake.scope.push(THIRD_PARTY)
    expect(await w.hold(9002)).toEqual({ ok: true, value: { ref: 'order 9002 put on hold, part of it already was (hold 502)' } })
  })
})

describe('releasing', () => {
  it('takes off only our hold, by its id; the order stays held while someone else\'s is on it', async () => {
    const w = world()
    w.parts(9005)[0]!.holds.push({ id: HOLD(77), handle: 'inhouse', ours: false }, { id: HOLD(78), handle: 'other', ours: true })
    expect(await w.release(9005)).toEqual({ ok: true, value: { ref: 'Inhouse hold released on order 9005, another hold still stops it (hold 500)' } })
    expect(w.fake.writes[0]!.variables).toEqual({ id0: 'gid://shopify/FulfillmentOrder/1005', holds0: [HOLD(500)] })
    expect(w.parts(9005)[0]!.holds.map(h => h.id)).toEqual([HOLD(77), HOLD(78)])
    expect(refusal(await w.release(9005))).toBe('no_hold')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('undoes a hold on every part, and an order with none is refused', async () => {
    const w = world()
    await w.hold(9002)
    expect(await w.release(9002)).toEqual({ ok: true, value: { ref: 'Inhouse hold released on order 9002 (holds 501, 502)' } })
    expect(w.parts(9002).map(p => p.status)).toEqual(['OPEN', 'OPEN'])
    expect(refusal(await w.release(9001))).toBe('no_hold')
  })

  // A permission taken away between the hold and its release. A hidden part leaves only parts we may write to; one shown by
  // its read can't be told from the rest, so then nothing is sent.
  it.each([['hidden', [], 1], ['shown by its read alone', ['read_third_party_fulfillment_orders'], 0]])('a part with our hold that is %s: never released as a whole, never "no hold"', async (_, reads, released) => {
    const w = world()
    await w.hold(9002)
    w.fake.scope = [...SHOPIFY_WRITE_SCOPES, MERCHANT, ...reads]
    w.regrant()
    if (released > 0) expect(part(await w.release(9002))).toEqual({ did: 'released', holds: ['501'], missingScope: THIRD_PARTY })
    expect(w.parts(9002).map(p => p.holds.length)).toEqual([1 - released, 1])
    // The part we could release is free now, so only the other one can still have our hold.
    const again = await w.release(9002)
    expect(again).toMatchObject({ ok: false, sent: 'no' })
    expect(missingScopeOf(errorOf(again).code, errorOf(again).message)).toBe(THIRD_PARTY)
    expect(w.parts(9002).map(p => p.holds.length)).toEqual([1 - released, 1])
    expect(w.fake.writes.slice(1).map(x => x.variables)).toEqual(released > 0 ? [{ id0: 'gid://shopify/FulfillmentOrder/1002', holds0: [HOLD(501)] }] : [])
  })

  it('a hold still listed after the release isn\'t done: one part of two, or the only one', async () => {
    const w = world()
    await w.hold(9002)
    w.answer(data => { (data.p1 as { fulfillmentOrder: { fulfillmentHolds: unknown[] } }).fulfillmentOrder.fulfillmentHolds = [{ id: HOLD(502) }] })
    expect(part(await w.release(9002))).toEqual({ did: 'released', holds: ['501'] })
    w.answer(data => { (data.p0 as { fulfillmentOrder: { fulfillmentHolds: unknown[] } }).fulfillmentOrder.fulfillmentHolds = [{ id: HOLD(500) }] })
    expect(await w.release(9005)).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })
})

describe('what a real store answers to the lookup', () => {
  type Body = { data: Record<string, unknown> | null; errors?: unknown[] }
  /** The lookup's answer, changed after the fake gave it. */
  const looking = (change: (b: Body) => void) => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isLookup = (await q.clone().text()).includes('query OrderFulfillmentParts')
      const r = await inner(q)
      if (!isLookup) return r
      const body = await r.json() as Body
      change(body)
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    return w
  }
  const gql = (path: unknown, code?: string) => ({ message: 'Access denied for example-write', path, extensions: code === undefined ? {} : { code } })
  const denied = (path: unknown) => gql(path, 'ACCESS_DENIED')
  const order = (b: Body) => b.data!.order as { id: string; fulfillmentOrders: { pageInfo: { hasNextPage: boolean } } }

  it('the lookup asks for no field of a location: the write app never holds read_locations', () => {
    expect(orderHold.lookup!.document({ orderId: ORDER(9001), reason: 'oversold' }).query).not.toMatch(/location/i)
  })

  it('the fake refuses such a field as Shopify does: its object is null, beside an error and the rest', () => {
    const parts = { order: { id: ORDER(1), part: [{ location: { isFulfillmentService: false } }] } }
    expect(withFieldScopes(parts, SHOPIFY_WRITE_SCOPES)).toMatchObject({
      data: { order: { id: ORDER(1), part: [{ location: null }] } },
      errors: [{ path: ['order', 'part', 0, 'location', 'isFulfillmentService'], extensions: { code: 'ACCESS_DENIED' } }],
    })
    expect(withFieldScopes(parts, ['read_locations'])).toEqual({ data: parts })
  })

  it.each<[string, (b: Body) => void]>([
    ['refused', b => { b.data!.shipments = null; b.errors = [denied(['shipments', 'fulfillments'])] }],
    ['missing', b => { delete b.data!.shipments }],
    ['in another shape', b => { b.data!.shipments = { fulfillments: [{ status: null }] } }],
  ])('the shipments are %s: the order is held and nothing is said of them', async (_, change) => {
    const w = looking(change)
    w.parts(9002)[0]!.status = 'CLOSED'
    expect(await w.hold(9002)).toEqual({ ok: true, value: { ref: 'order 9002 put on hold (hold 501)' } })
  })

  it.each<[string, (b: Body) => void, string]>([
    ['a field refused beside the rest of the order', b => { b.errors = [denied(['order', 'x'])] }, 'upstream unavailable: lookup ACCESS_DENIED'],
    ['the whole order refused', b => { b.data!.order = null; b.errors = [denied(['order', 'fulfillmentOrders'])] }, 'upstream rejected the request: lookup ACCESS_DENIED'],
    ['a query that costs too much', b => { b.data = null; b.errors = [gql(undefined, 'MAX_COST_EXCEEDED')] }, 'upstream unavailable: lookup MAX_COST_EXCEEDED'],
    ['an error whose code isn\'t a plain name', b => { b.data = null; b.errors = [gql(undefined, 'undefinedField example-write'), gql(undefined)] }, 'upstream unavailable: lookup uncoded'],
    ['the shipments refused beside an error of the order\'s', b => { b.errors = [denied(['shipments']), gql(['order'], 'INTERNAL_SERVER_ERROR')] }, 'upstream unavailable: lookup INTERNAL_SERVER_ERROR'],
    ['no data', b => { b.data = null }, 'upstream unavailable: lookup no_data'],
    ['another shape', b => { order(b).id = ORDER(1) }, 'upstream unavailable: lookup shape'],
    ['more parts than a page', b => { order(b).fulfillmentOrders.pageInfo.hasNextPage = true }, 'upstream unavailable: lookup more_parts'],
  ])('%s: nothing is sent, and the failure names its step in the log', async (_, change, message) => {
    const w = looking(change)
    for (const r of [await w.hold(9001), await w.release(9005)]) {
      expect(r).toMatchObject({ ok: false, error: { message }, sent: 'no' })
      expect(errorOf(r).step).toBe(message.slice(message.indexOf('lookup')))
    }
    expect(w.fake.writes).toEqual([])
  })

  it('a permission taken away since the grant: the next try names it, though the shipments still answer', async () => {
    const w = looking(b => {
      w.fake.scope = [...SHOPIFY_WRITE_SCOPES]
      b.data!.order = null
      b.errors = [denied(['order', 'fulfillmentOrders'])]
      expect(b.data!.shipments).not.toBeNull()
    })
    expect(await w.hold(9001)).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    const next = await w.hold(9001)
    expect(missingScopeOf(errorOf(next).code, errorOf(next).message)).toBe(MERCHANT)
    expect(w.fake.issuedTokens).toHaveLength(2)
  })

  it('only a lookup\'s own words are a step', () => {
    expect(lookupError('upstream_unavailable')).toEqual({ code: 'upstream_unavailable', message: 'upstream unavailable: lookup', step: 'lookup' })
    for (const why of ['example.com', 'two words', 'x'.repeat(65)]) expect(lookupError('upstream_unavailable', why)).not.toHaveProperty('step')
    expect(hubError('upstream_unavailable', 'lookup shape')).not.toHaveProperty('step')
  })
})

it('reads nothing but the exact words of a partly-done hold', () => {
  const P = 'upstream rejected the request: part held; holds 1,2'
  expect(orderPartOf('upstream_rejected', P)).toEqual({ did: 'held', holds: ['1', '2'] })
  for (const [code, message] of [['upstream_unavailable', P], ['upstream_rejected', `${P}; missing <b>`], ['upstream_rejected', `x ${P}`], ['upstream_rejected', undefined]] as const) expect(orderPartOf(code, message)).toBeNull()
})
