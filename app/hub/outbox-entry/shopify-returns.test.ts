// A return request approved or declined, and a return processed with its restock, through the shared write core against
// the fake write upstream. Ways it can go wrong, written first:
// - processing sends a field that moves money (a refund, an exchange, shipping, duties, a tip);
// - a return already answered or processed is sent again, or a lost answer is settled by sending again;
// - Shopify emails the customer when nobody asked for it;
// - another return than the approved one is changed: another name, or other units than the ones approved;
// - a store without the returns permission isn't told which one is missing;
// - an answer that doesn't show the change reads as done;
// - units a refund already put back in stock are restocked a second time, or units a return put back are by a refund;
// - a store that doesn't let the write app read returns loses its refunds with a restock;
// - a closed return Shopify won't process fails with no word about reopening it;
// - a refund whose lookup Shopify refuses reads as a tool that couldn't be reached, blames a return nothing ties to it, or
//   puts an id or Shopify's words in the log.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fc from 'fast-check'
import type { WriteResult } from '../index/contract'
import { START_MS } from '../signin/testing/kit'
import { refundLookup } from '../packs/ecommerce-shopify/write/ops/refund-create'
import { ReturnProcessArgsSchema, returnProcess } from '../packs/ecommerce-shopify/write/ops/returns'
import { SHOPIFY_WRITE_ACCOUNT, SHOPIFY_WRITE_SCOPES } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP } from '../../test/upstreams/shopify/write/server'
import { parseOperation, queryCost } from '../../test/upstreams/shopify/server'
import { missingScopeOf } from '../../shared/missing-scope'
import { settingRefusalOf } from '../../shared/setting-refusal'

const ORDER = (n: number) => `gid://shopify/Order/${n}`
const PLACE = (n: number) => `gid://shopify/Location/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }
/** The fake's open return (two units of one line, one of another), its waiting request and its finished return. */
const OPEN = { orderId: ORDER(9001), returnName: '#9001-R1' }
const ASKED = { orderId: ORDER(9002), returnName: '#9002-R1' }
const DONE = { orderId: ORDER(9003), returnName: '#9003-R1' }
const WHOLE = { ...OPEN, locationId: PLACE(601), units: 3 }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(scope?: readonly string[]) {
  const fake = createShopifyWriteUpstream()
  if (scope) fake.scope = [...scope]
  const core = writeCore(fake)
  const run = (operation: string, args: unknown) => core.run({ operation, accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args })
  const approve = (args: object = ASKED) => run('shopify.return.approve', args)
  const decline = (args: object = { ...ASKED, reason: 'final_sale' }) => run('shopify.return.decline', args)
  const process = (args: object = WHOLE) => run('shopify.return.process', args)
  const named = (name: string) => fake.returns.find(r => r.name === name)!
  /** The store runs the next write, and its answer never arrives. */
  const loseAnswer = () => {
    const inner = fake.fetch
    fake.fetch = async q => {
      const isWrite = (await q.clone().text()).includes('mutation Return')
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
      const isWrite = (await q.clone().text()).includes('mutation Return')
      const r = await inner(q)
      if (!isWrite) return r
      const body = await r.json() as { data: Record<string, unknown> }
      change(body.data)
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
  }
  return { fake, core, run, approve, decline, process, named, loseAnswer, answer }
}
const refusal = (r: WriteResult) => {
  expect(r).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
  return settingRefusalOf(errorOf(r).code, errorOf(r).message)
}
const input = (w: ReturnType<typeof world>, n = 0) => (w.fake.writes[n]!.variables as { input: Record<string, unknown> }).input

describe('answering a return request', () => {
  it('approves the request by its id, and asks for no email unless told to', async () => {
    const w = world()
    expect(await w.approve()).toEqual({ ok: true, value: { ref: 'return #9002-R1 approved' } })
    expect(input(w)).toEqual({ id: 'gid://shopify/Return/3002', notifyCustomer: false })
    expect(w.named('#9002-R1')).toMatchObject({ status: 'OPEN', answered: { emailed: false } })
  })

  it('declines with the reason and the note, and without a note sends none', async () => {
    const w = world()
    expect(await w.decline({ ...ASKED, reason: 'return_period_ended', note: 'Past the 30 days.\nSorry.' })).toEqual({ ok: true, value: { ref: 'return #9002-R1 declined' } })
    expect(input(w)).toEqual({ id: 'gid://shopify/Return/3002', notifyCustomer: false, declineReason: 'RETURN_PERIOD_ENDED', declineNote: 'Past the 30 days.\nSorry.' })
    expect(w.named('#9002-R1').status).toBe('DECLINED')
    const bare = world()
    await bare.decline({ ...ASKED, reason: 'other' })
    expect(input(bare)).toEqual({ id: 'gid://shopify/Return/3002', notifyCustomer: false, declineReason: 'OTHER' })
  })

  it('emails the customer only when the arguments say so, and the result says it was asked', async () => {
    const w = world()
    expect(await w.approve({ ...ASKED, notifyCustomer: true })).toEqual({ ok: true, value: { ref: 'return #9002-R1 approved, Shopify was asked to email the customer' } })
    expect(input(w).notifyCustomer).toBe(true)
    const d = world()
    expect(await d.decline({ ...ASKED, reason: 'final_sale', notifyCustomer: true })).toEqual({ ok: true, value: { ref: 'return #9002-R1 declined, Shopify was asked to email the customer' } })
    expect(d.named('#9002-R1').answered).toEqual({ emailed: true, reason: 'FINAL_SALE' })
  })

  it('a request already answered that way is refused as already done, and nothing is sent', async () => {
    const w = world()
    expect(refusal(await w.approve(OPEN))).toBe('already')
    expect(refusal(await w.approve(DONE))).toBe('already')
    w.named('#9002-R1').status = 'DECLINED'
    expect(refusal(await w.decline())).toBe('already')
    expect(w.fake.writes).toEqual([])
  })

  it('a return that isn\'t waiting for this answer is refused by its status: an approval of a declined one, a decline of an approved one', async () => {
    const w = world()
    expect(refusal(await w.decline({ ...OPEN, reason: 'other' }))).toBe('return_status')
    expect(refusal(await w.decline({ ...DONE, reason: 'other' }))).toBe('return_status')
    w.named('#9002-R1').status = 'DECLINED'
    expect(refusal(await w.approve())).toBe('return_status')
    w.named('#9002-R1').status = 'CANCELED'
    expect(refusal(await w.approve())).toBe('return_status')
    expect(refusal(await w.decline())).toBe('return_status')
    expect(w.fake.writes).toEqual([])
  })

  it('a name the order has no return for is refused by name, and never another order\'s return', async () => {
    const w = world()
    expect(refusal(await w.approve({ ...ASKED, returnName: '#9002-R2' }))).toBe('return_not_found')
    expect(refusal(await w.approve({ orderId: ORDER(9001), returnName: '#9002-R1' }))).toBe('return_not_found')
    expect(w.fake.writes).toEqual([])
  })

  it.each(['approve', 'decline'] as const)('an answer to %s that got lost is unclear, and the next try reads the return instead of sending again', async op => {
    const w = world()
    w.loseAnswer()
    expect(await w[op]()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refusal(await w[op]())).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
  })

  it('a send that timed out before the store ran it is unclear too, and the next try sends it once', async () => {
    const fake = createShopifyWriteUpstream()
    const core = writeCore(fake, { writeTimeoutMs: 30 })
    const approve = () => core.run({ operation: 'shopify.return.approve', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args: ASKED })
    fake.faults['shopify.return.approve'] = 'timeout'
    expect(await approve()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    delete fake.faults['shopify.return.approve']
    expect(await approve()).toMatchObject({ ok: true })
    expect(fake.writes.filter(x => x.outcome === 'succeed')).toHaveLength(1)
  })

  it.each([
    ['another status', (d: Record<string, unknown>) => { (d.returnApproveRequest as { return: { status: string } }).return.status = 'REQUESTED' }],
    ['another return', (d: Record<string, unknown>) => { (d.returnApproveRequest as { return: { id: string } }).return.id = 'gid://shopify/Return/1' }],
    ['no return and no error', (d: Record<string, unknown>) => { d.returnApproveRequest = { return: null, userErrors: [] } }],
  ])('an answer with %s isn\'t done: unclear, never ok', async (_, change) => {
    const w = world()
    w.answer(change)
    expect(await w.approve()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })

  it('refuses every argument outside the shape before any request', async () => {
    const w = world()
    for (const args of [
      { ...ASKED, returnName: '' }, { ...ASKED, returnName: 'x'.repeat(41) }, { ...ASKED, returnName: '#1\n#2' }, { ...ASKED, returnName: '#1\u202e' },
      { ...ASKED, orderId: 'gid://shopify/Return/3002' }, { ...ASKED, notifyCustomer: 'yes' }, { ...ASKED, returnId: 'gid://shopify/Return/3002' },
    ]) expect(await w.approve(args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    for (const args of [
      ASKED, { ...ASKED, reason: 'OTHER' }, { ...ASKED, reason: 'other', note: '' }, { ...ASKED, reason: 'other', note: 'x'.repeat(501) }, { ...ASKED, reason: 'other', note: 'tab\there' },
      { ...ASKED, reason: 'other', refund: true },
    ]) expect(await w.decline(args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })
})

describe('processing a return', () => {
  it('receives every unit left, restocks each at the one location, closes the return and refunds nothing', async () => {
    const w = world()
    expect(await w.process()).toEqual({ ok: true, value: { ref: 'return #9001-R1 processed, 3 units restocked at location 601, no refund issued' } })
    expect(input(w)).toEqual({
      returnId: 'gid://shopify/Return/3001',
      notifyCustomer: false,
      returnLineItems: [
        { id: 'gid://shopify/ReturnLineItem/3101', quantity: 2, dispositions: [{ reverseFulfillmentOrderLineItemId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3301', quantity: 2, locationId: PLACE(601), dispositionType: 'RESTOCKED' }] },
        { id: 'gid://shopify/ReturnLineItem/3102', quantity: 1, dispositions: [{ reverseFulfillmentOrderLineItemId: 'gid://shopify/ReverseFulfillmentOrderLineItem/3302', quantity: 1, locationId: PLACE(601), dispositionType: 'RESTOCKED' }] },
      ],
    })
    expect(w.named('#9001-R1')).toMatchObject({ status: 'CLOSED', processEmailed: false, restocked: [{ line: 'gid://shopify/ReturnLineItem/3101', location: PLACE(601), units: 2 }, { line: 'gid://shopify/ReturnLineItem/3102', location: PLACE(601), units: 1 }] })
    expect(w.fake.refunds).toEqual([])
  })

  it('only what is left of a partly processed return is sent', async () => {
    const w = world()
    Object.assign(w.named('#9001-R1').lines[0]!, { processed: 2, disposed: 2 })
    expect(await w.process({ ...WHOLE, units: 1, locationId: PLACE(602) })).toEqual({ ok: true, value: { ref: 'return #9001-R1 processed, 1 unit restocked at location 602, no refund issued' } })
    expect((input(w).returnLineItems as { id: string }[]).map(l => l.id)).toEqual(['gid://shopify/ReturnLineItem/3102'])
  })

  it('emails the customer only when the arguments say so', async () => {
    const w = world()
    expect(await w.process({ ...WHOLE, notifyCustomer: true })).toMatchObject({ ok: true, value: { ref: 'return #9001-R1 processed, 3 units restocked at location 601, no refund issued, Shopify was asked to email the customer' } })
    expect(input(w).notifyCustomer).toBe(true)
    expect(w.named('#9001-R1').processEmailed).toBe(true)
  })

  it('a return already processed is refused as already done; one never approved, declined or cancelled by its status', async () => {
    const w = world()
    expect(refusal(await w.process({ ...DONE, locationId: PLACE(601), units: 1 }))).toBe('already')
    expect(refusal(await w.process({ ...ASKED, locationId: PLACE(601), units: 1 }))).toBe('return_status')
    for (const status of ['DECLINED', 'CANCELED'] as const) {
      w.named('#9001-R1').status = status
      expect(refusal(await w.process()), status).toBe('return_status')
    }
    expect(refusal(await w.process({ ...WHOLE, returnName: '#9001-R9' }))).toBe('return_not_found')
    expect(w.fake.writes).toEqual([])
  })

  it('other units than the approved ones are refused: fewer, more, or changed since the card', async () => {
    const w = world()
    expect(refusal(await w.process({ ...WHOLE, units: 2 }))).toBe('return_units')
    expect(refusal(await w.process({ ...WHOLE, units: 4 }))).toBe('return_units')
    w.named('#9001-R1').lines[1]!.processed = 1
    expect(refusal(await w.process())).toBe('return_units')
    expect(w.fake.writes).toEqual([])
  })

  it('an answer that got lost is unclear, and the next try reads the return instead of restocking twice', async () => {
    const w = world()
    w.loseAnswer()
    expect(await w.process()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect(refusal(await w.process())).toBe('already')
    expect(w.fake.writes).toHaveLength(1)
    expect(w.named('#9001-R1').restocked).toHaveLength(2)
  })

  it('a send that timed out before the store ran it is unclear, and the next try processes it once', async () => {
    const fake = createShopifyWriteUpstream()
    const core = writeCore(fake, { writeTimeoutMs: 30 })
    const process = () => core.run({ operation: 'shopify.return.process', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args: WHOLE })
    fake.faults['shopify.return.process'] = 'timeout'
    expect(await process()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    delete fake.faults['shopify.return.process']
    expect(await process()).toMatchObject({ ok: true })
    expect(fake.returns.find(r => r.name === '#9001-R1')!.restocked).toHaveLength(2)
  })

  it.each([
    ['a line still to process', (d: Record<string, unknown>) => { (d.returnProcess as { return: { returnLineItems: { nodes: { processableQuantity: number }[] } } }).return.returnLineItems.nodes[1]!.processableQuantity = 1 }],
    ['a sent line missing', (d: Record<string, unknown>) => { (d.returnProcess as { return: { returnLineItems: { nodes: unknown[] } } }).return.returnLineItems.nodes.pop() }],
    ['another return', (d: Record<string, unknown>) => { (d.returnProcess as { return: { id: string } }).return.id = 'gid://shopify/Return/1' }],
  ])('an answer with %s isn\'t done: only every sent line read back as processed is', async (_, change) => {
    const w = world()
    w.answer(change)
    expect(await w.process()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
  })

  it('Shopify refusing the restock is a refusal: nothing went out', async () => {
    const w = world()
    expect(await w.process({ ...WHOLE, locationId: PLACE(999) })).toMatchObject({ ok: false, error: { code: 'upstream_rejected' }, sent: 'no' })
    expect(w.named('#9001-R1').restocked).toEqual([])
  })

  it('refuses every argument outside the shape before any request: a refund, an amount, no location, no units', async () => {
    const w = world()
    const { locationId: _l, ...noPlace } = WHOLE
    const { units: _u, ...noUnits } = WHOLE
    for (const args of [
      noPlace, noUnits, { ...WHOLE, units: 0 }, { ...WHOLE, units: 1.5 }, { ...WHOLE, units: 10_001 }, { ...WHOLE, locationId: 'gid://shopify/Order/601' },
      { ...WHOLE, refund: true }, { ...WHOLE, amount: { minor: 100, currency: 'USD' } }, { ...WHOLE, financialTransfer: {} }, { ...WHOLE, refundShipping: { fullRefund: true } },
      { ...WHOLE, refundDuties: [] }, { ...WHOLE, exchangeLineItems: [] }, { ...WHOLE, tipLineId: 'gid://shopify/TipLine/1' }, { ...WHOLE, note: 'x' },
    ]) expect(await w.process(args), JSON.stringify(args)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    expect(w.fake.requests).toEqual([])
  })
})

describe('no refund is ever part of a processed return', () => {
  const ALLOWED = ['notifyCustomer', 'returnId', 'returnLineItems']
  const LINE = ['dispositions', 'id', 'quantity']
  const DISPOSITION = ['dispositionType', 'locationId', 'quantity', 'reverseFulfillmentOrderLineItemId']
  const keys = (v: object) => Object.keys(v).sort()

  it('whatever the arguments and the return, the input holds the return, its lines, their restock and the email: nothing else', () => {
    const lineArb = fc.record({ units: fc.integer({ min: 1, max: 40 }), done: fc.integer({ min: 0, max: 40 }) }).map(l => ({ units: l.units, done: Math.min(l.done, l.units - 1) }))
    fc.assert(fc.property(fc.array(lineArb, { minLength: 1, maxLength: 6 }), fc.boolean(), fc.integer({ min: 1, max: 9999 }), (lines, notifyCustomer, place) => {
      const units = lines.reduce((n, l) => n + l.units - l.done, 0)
      const a = ReturnProcessArgsSchema.parse({ ...OPEN, locationId: PLACE(place), units, notifyCustomer })
      const data = {
        order: {
          id: OPEN.orderId,
          refunds: [],
          returns: {
            pageInfo: { hasNextPage: false },
            nodes: [{
              id: 'gid://shopify/Return/3001', name: OPEN.returnName, status: 'OPEN',
              returnLineItems: { pageInfo: { hasNextPage: false }, nodes: lines.map((l, i) => ({ id: `gid://shopify/ReturnLineItem/${i + 1}`, processableQuantity: l.units - l.done, unprocessedQuantity: l.units - l.done, fulfillmentLineItem: { id: `gid://shopify/FulfillmentLineItem/${i + 1}`, lineItem: { id: `gid://shopify/LineItem/${i + 1}` } } })) },
              reverseFulfillmentOrders: {
                pageInfo: { hasNextPage: false },
                nodes: [{ lineItems: { pageInfo: { hasNextPage: false }, nodes: lines.map((l, i) => ({ id: `gid://shopify/ReverseFulfillmentOrderLineItem/${i + 1}`, totalQuantity: l.units, fulfillmentLineItem: { id: `gid://shopify/FulfillmentLineItem/${i + 1}` }, dispositions: l.done > 0 ? [{ quantity: l.done }] : [] })) } }],
              },
            }],
          },
        },
      }
      const looked = returnProcess.lookup!.decide(data, a, ['write_returns'], START_MS)
      if (!looked.ok) throw new Error('the lookup refused a return it can process')
      const { variables } = returnProcess.document(a, { idempotencyKey: 'k', looked: looked.value, nowMs: START_MS })
      const sent = variables.input as { returnLineItems: { quantity: number; dispositions: { quantity: number; dispositionType: string; locationId: string }[] }[]; notifyCustomer: boolean }
      expect(Object.keys(variables).sort()).toEqual(['input', 'lines'])
      expect(keys(sent)).toEqual(ALLOWED)
      expect(sent.notifyCustomer).toBe(notifyCustomer)
      for (const l of sent.returnLineItems) {
        expect(keys(l)).toEqual(LINE)
        for (const d of l.dispositions) {
          expect(keys(d)).toEqual(DISPOSITION)
          expect(d).toMatchObject({ dispositionType: 'RESTOCKED', locationId: PLACE(place) })
        }
        expect(l.dispositions.reduce((n, d) => n + d.quantity, 0)).toBe(l.quantity)
      }
      expect(sent.returnLineItems.reduce((n, l) => n + l.quantity, 0)).toBe(units)
      expect(JSON.stringify(variables)).not.toMatch(/refund|financial|exchange|tip|duties|amount|money/i)
    }))
  })

  it('the mutation asks Shopify for no money field back either', () => {
    const { query } = returnProcess.document(ReturnProcessArgsSchema.parse(WHOLE), { idempotencyKey: 'k', looked: { returnId: 'gid://shopify/Return/3001', closed: false, lines: [] }, nowMs: START_MS })
    expect(query).not.toMatch(/refund|financial|exchange|transaction|amount/i)
  })

  it('two return lines from one shipped line share its reverse lines, and units no reverse line can take stop the send', () => {
    const a = ReturnProcessArgsSchema.parse({ ...OPEN, locationId: PLACE(601), units: 5 })
    const from = { id: 'gid://shopify/FulfillmentLineItem/1', lineItem: { id: 'gid://shopify/LineItem/1' } }
    const lookup = (room: number) => returnProcess.lookup!.decide({
      order: {
        id: OPEN.orderId,
        refunds: [],
        returns: {
          pageInfo: { hasNextPage: false },
          nodes: [{
            id: 'gid://shopify/Return/3001', name: OPEN.returnName, status: 'OPEN',
            returnLineItems: { pageInfo: { hasNextPage: false }, nodes: [{ id: 'gid://shopify/ReturnLineItem/1', processableQuantity: 3, unprocessedQuantity: 3, fulfillmentLineItem: from }, { id: 'gid://shopify/ReturnLineItem/2', processableQuantity: 2, unprocessedQuantity: 2, fulfillmentLineItem: from }] },
            reverseFulfillmentOrders: {
              pageInfo: { hasNextPage: false },
              nodes: [{ lineItems: { pageInfo: { hasNextPage: false }, nodes: [
                { id: 'gid://shopify/ReverseFulfillmentOrderLineItem/1', totalQuantity: 4, fulfillmentLineItem: from, dispositions: [] },
                { id: 'gid://shopify/ReverseFulfillmentOrderLineItem/2', totalQuantity: room, fulfillmentLineItem: from, dispositions: [] },
              ] } }],
            },
          }],
        },
      },
    }, a, ['write_returns'], START_MS)
    const fits = lookup(1)
    expect(fits.ok && fits.value.lines.map(l => l.dispositions.map(d => [d.reverseFulfillmentOrderLineItemId.slice(-1), d.quantity]))).toEqual([[['1', 3]], [['1', 1], ['2', 1]]])
    const short = lookup(0)
    expect(!short.ok && short.result).toMatchObject({ ok: false, error: { code: 'upstream_unavailable', step: 'lookup dispositions' }, sent: 'no' })
  })
})

describe('a store that can\'t reach the return', () => {
  it.each([
    ['none of the returns permissions', [...SHOPIFY_WRITE_SCOPES]],
    ['only the read', [...SHOPIFY_WRITE_SCOPES, 'read_returns']],
  ])('with %s, every return change names write_returns as missing and asks the store for nothing more', async (_, scope) => {
    const w = world(scope)
    for (const r of [await w.approve(), await w.decline(), await w.process()]) {
      expect(r).toMatchObject({ ok: false, error: { code: 'scope_mismatch' }, sent: 'no' })
      expect(missingScopeOf(errorOf(r).code, errorOf(r).message)).toBe('write_returns')
    }
    expect(w.fake.writes).toEqual([])
    expect(w.fake.reads).toEqual([])
  })

  it('an order the store doesn\'t show may be too old for the write app, and only while it can\'t reach old orders', async () => {
    const gone = { orderId: ORDER(9999), returnName: '#9999-R1' }
    const limited = world([...SHOPIFY_WRITE_SCOPES, 'write_returns'])
    expect(refusal(await limited.approve(gone))).toBe('order_out_of_reach')
    expect(refusal(await limited.process({ ...gone, locationId: PLACE(601), units: 1 }))).toBe('order_out_of_reach')
    const whole = world([...SHOPIFY_WRITE_SCOPES, 'write_returns', 'read_all_orders'])
    expect(refusal(await whole.decline({ ...gone, reason: 'other' }))).toBeNull()
  })

  it('more returns than a page, or a return\'s lines cut at theirs, stop the send with the step named', async () => {
    const w = world()
    const inner = w.fake.fetch
    const cut = (change: (order: { returns: { nodes: { returnLineItems?: { pageInfo: { hasNextPage: boolean } } }[]; pageInfo: { hasNextPage: boolean } } }) => void) => {
      w.fake.fetch = async q => {
        const r = await inner(q)
        if (!new URL(q.url).pathname.endsWith('/graphql.json')) return r
        const body = await r.json() as { data: { order?: Parameters<typeof change>[0] } }
        if (body.data.order) change(body.data.order)
        return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
      }
    }
    cut(o => { o.returns.pageInfo.hasNextPage = true })
    expect(await w.approve({ ...ASKED, returnName: '#9002-R7' })).toMatchObject({ ok: false, error: { step: 'lookup more_returns' }, sent: 'no' })
    cut(o => { o.returns.nodes[0]!.returnLineItems!.pageInfo.hasNextPage = true })
    expect(await w.process()).toMatchObject({ ok: false, error: { step: 'lookup more_lines' }, sent: 'no' })
    expect(w.fake.writes).toEqual([])
  })

  it('units left that Shopify lets none of be processed are refused by the return\'s status, never as already done', async () => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const r = await inner(q)
      if (!new URL(q.url).pathname.endsWith('/graphql.json')) return r
      const body = await r.json() as { data: { order?: { returns: { nodes: { returnLineItems: { nodes: { processableQuantity: number }[] } }[] } } } }
      for (const l of body.data.order?.returns.nodes[0]!.returnLineItems.nodes ?? []) l.processableQuantity = 0
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    expect(refusal(await w.process())).toBe('return_status')
    expect(w.fake.writes).toEqual([])
  })
})

describe('units that are back in stock already', () => {
  const SHIRT = 'gid://shopify/LineItem/90011'
  const refund = (n: number, more: { restocked?: { lineItemId: string; quantity: number }[]; returnId?: string } = {}) =>
    ({ id: `gid://shopify/Refund/${n}`, orderId: ORDER(9001), amountMinor: 1245, notify: false, ...more })

  it('a refund made by itself that restocked an item of the return stops the processing: nothing is restocked twice', async () => {
    const w = world()
    w.fake.refunds.push(refund(5001, { restocked: [{ lineItemId: SHIRT, quantity: 1 }] }))
    expect(refusal(await w.process())).toBe('restocked_by_refund')
    expect(w.fake.writes).toEqual([])
    expect(w.named('#9001-R1').restocked).toEqual([])
  })

  it('a refund that restocked nothing, another item, or belongs to a return leaves the processing alone', async () => {
    const w = world()
    w.fake.refunds.push(refund(5001), refund(5002, { restocked: [{ lineItemId: 'gid://shopify/LineItem/90012', quantity: 1 }] }), refund(5003, { restocked: [{ lineItemId: SHIRT, quantity: 1 }], returnId: 'gid://shopify/Return/3009' }))
    expect(await w.process()).toMatchObject({ ok: true })
    expect(w.named('#9001-R1').restocked.reduce((n, r) => n + r.units, 0)).toBe(3)
  })

  it('more refunds than the read holds can\'t be counted: refused in its own words, since trying again never helps', async () => {
    const w = world()
    for (let n = 0; n < 6; n++) w.fake.refunds.push(refund(5001 + n))
    expect(refusal(await w.process())).toBe('refunds_uncounted')
    expect(w.fake.writes).toEqual([])
  })

  it('a refund with more lines than the read holds is refused the same way', async () => {
    const w = world()
    w.fake.refunds.push(refund(5001))
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const r = await inner(q)
      if (!new URL(q.url).pathname.endsWith('/graphql.json')) return r
      const body = await r.json() as { data: { order?: { refunds?: { refundLineItems: { pageInfo: { hasNextPage: boolean } } }[] } } }
      for (const f of body.data.order?.refunds ?? []) f.refundLineItems.pageInfo.hasNextPage = true
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    expect(refusal(await w.process())).toBe('refunds_uncounted')
    expect(w.fake.writes).toEqual([])
  })
})

describe('a refund with a restock, on an order with returns', () => {
  const SHIRT = 'gid://shopify/LineItem/90011'
  const TOTE = 'gid://shopify/LineItem/90012'
  const PRICE: Record<string, number> = { [SHIRT]: 1245, [TOTE]: 500 }
  function refunds(scope?: readonly string[]) {
    const w = world(scope)
    const refund = (line = SHIRT, restock = true) => w.core.run({
      operation: 'shopify.refund.create', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, idempotencyKey: 'ac_AAAAAAAAAAAAAAAAAAAAAA:1',
      args: { orderId: ORDER(9001), lines: [{ lineItemId: line, quantity: 1 }], amount: { minor: PRICE[line], currency: 'USD' }, restock, ...(restock ? { restockLocationId: PLACE(601) } : {}), notifyCustomer: false },
    })
    const sent = () => w.fake.writes.filter(x => x.operation === 'shopify.refund.create').map(x => (x.variables.input as { refundLineItems: { restockType: string }[] }).refundLineItems.map(l => l.restockType).join())
    const line = w.named('#9001-R1').lines[0]!
    /** Changes the order's returns as the next lookups answer them. */
    const patch = (change: (returns: Cut) => void) => {
      const inner = w.fake.fetch
      w.fake.fetch = async q => {
        const r = await inner(q)
        if (!new URL(q.url).pathname.endsWith('/graphql.json')) return r
        const body = await r.json() as { data: { returned?: { returns: Cut } } }
        if (body.data.returned) change(body.data.returned.returns)
        return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
      }
    }
    return { ...w, refund, sent, line, patch }
  }
  type Page<T> = { nodes: T[]; pageInfo: { hasNextPage: boolean } }
  type Cut = Page<{ reverseFulfillmentOrders: Page<{ lineItems: Page<{ fulfillmentLineItem: unknown }> }> }>

  it('is refused once a processed return put units of that line back: nothing is restocked twice', async () => {
    const w = refunds()
    expect(await w.process()).toMatchObject({ ok: true })
    const r = await w.refund()
    expect(r).toMatchObject({ ok: false, sent: 'no' })
    expect(refusal(r)).toBe('restocked_by_return')
    expect(w.sent()).toEqual([])
    expect(w.fake.refunds).toEqual([])
  })

  it('without a restock goes out on that same order, and its lookup never asks for the returns', async () => {
    const w = refunds()
    await w.process()
    expect(await w.refund(SHIRT, false)).toMatchObject({ ok: true })
    expect(w.sent()).toEqual(['NO_RESTOCK'])
    expect(Object.keys(w.fake.reads.at(-1)!.variables).sort()).toEqual(['lineItemIds', 'orderId', 'refundLineItems', 'shippingAmount'])
  })

  it('one unit put back is enough to refuse, while the return is still open too', async () => {
    const w = refunds()
    w.line.processed = w.line.disposed = 1
    expect(refusal(await w.refund())).toBe('restocked_by_return')
    expect(w.sent()).toEqual([])
  })

  it('goes out as before beside a return nothing of which was processed, whatever its status', async () => {
    for (const status of ['REQUESTED', 'OPEN', 'CLOSED', 'DECLINED', 'CANCELED'] as const) {
      const w = refunds()
      w.named('#9001-R1').status = status
      expect(await w.refund(), status).toMatchObject({ ok: true })
      expect(w.sent(), status).toEqual(['RETURN'])
    }
  })

  it('goes out for units a return took in and didn\'t restock', async () => {
    for (const disposedAs of ['NOT_RESTOCKED', 'PROCESSING_REQUIRED', 'MISSING'] as const) {
      const w = refunds()
      Object.assign(w.line, { processed: 2, disposed: 2, disposedAs })
      expect(await w.refund(), disposedAs).toMatchObject({ ok: true })
      expect(w.sent(), disposedAs).toEqual(['RETURN'])
    }
  })

  it('goes out for another item of the order, as a return once it has shipped and as a cancel before', async () => {
    for (const [unfulfilled, type] of [[0, 'RETURN'], [3, 'CANCEL']] as const) {
      const w = refunds()
      await w.process()
      w.fake.refundOrders.get(ORDER(9001))!.lines[1]!.unfulfilled = unfulfilled
      expect(await w.refund(TOTE), type).toMatchObject({ ok: true })
      expect(w.sent()).toEqual([type])
    }
  })

  it('is refused when Shopify shows no return though the order says it has one', async () => {
    const w = refunds()
    w.patch(p => { p.nodes = [] })
    expect(refusal(await w.refund())).toBe('returns_uncounted')
    expect(w.sent()).toEqual([])
  })

  it('is refused when the returns can\'t all be read, or Shopify ties restocked units to no line', async () => {
    const more = refunds()
    const one = more.named('#9001-R1')
    for (let n = 2; n <= 6; n++) more.fake.returns.push({ ...one, id: `gid://shopify/Return/${3100 + n}`, name: `#9001-R${n}` })
    const lines = refunds()
    const r1 = lines.named('#9001-R1')
    r1.lines = Array.from({ length: 16 }, () => ({ ...r1.lines[1]! }))
    const reverse = refunds()
    reverse.patch(p => { p.nodes[0]!.reverseFulfillmentOrders.pageInfo.hasNextPage = true })
    const loose = refunds()
    await loose.process()
    loose.patch(p => { for (const l of p.nodes[0]!.reverseFulfillmentOrders.nodes[0]!.lineItems.nodes) l.fulfillmentLineItem = null })
    for (const [i, w] of [more, lines, reverse, loose].entries()) {
      expect(refusal(await w.refund()), String(i)).toBe('returns_uncounted')
      expect(w.sent(), String(i)).toEqual([])
      // Units that never shipped are in no return, so their cancel isn't held up.
      expect(await w.refund(TOTE), String(i)).toMatchObject({ ok: true })
    }
  })

  it('in a store that doesn\'t show the write app its returns goes out only when the order has none', async () => {
    const none = refunds(SHOPIFY_WRITE_SCOPES)
    none.fake.returns = []
    expect(await none.refund()).toMatchObject({ ok: true })
    expect(none.sent()).toEqual(['RETURN'])
    const some = refunds(SHOPIFY_WRITE_SCOPES)
    expect(refusal(await some.refund())).toBe('returns_uncounted')
    expect(some.sent()).toEqual([])
    expect(await some.refund(SHIRT, false)).toMatchObject({ ok: true })
    expect(some.sent()).toEqual(['NO_RESTOCK'])
  })

  it('asks for no more than one query may cost, with as many lines as a refund takes', () => {
    const doc = refundLookup({ orderId: ORDER(9001), lines: Array.from({ length: 50 }, (_, n) => ({ lineItemId: `gid://shopify/LineItem/${n + 1}`, quantity: 1 })), amount: { minor: 100, currency: 'USD' }, restock: true })
    expect(queryCost(parseOperation(doc.query), doc.variables)).toBeLessThan(1000)
  })
})

describe('a refund whose lookup Shopify refuses', () => {
  const SHIRT = 'gid://shopify/LineItem/90011'
  const CANARY = 'CANARY-Alex-Moore'
  type Body = { data: Record<string, unknown> | null; errors?: unknown[] }
  /**
   * Shopify's refusal as house saw it on orders with a processed return: BAD_REQUEST beside part of the data. Which field
   * it refuses isn't known, so `suggestedRefund` here is only an example.
   */
  const partly = (b: Body, code: unknown = 'BAD_REQUEST', path: unknown[] = ['order', 'suggestedRefund']) => {
    (b.data!.order as Record<string, unknown>).suggestedRefund = null
    b.errors = [{ message: CANARY, path, extensions: { code } }]
  }
  function refused(change: (b: Body) => void = b => partly(b)) {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isLookup = (await q.clone().text()).includes('query RefundSuggestion')
      const r = await inner(q)
      if (!isLookup) return r
      const body = await r.json() as Body
      change(body)
      return Response.json(body, { headers: { 'X-Shopify-API-Version': '2026-10' } })
    }
    const refund = (restock = false, lineItemId = SHIRT) => w.core.run({
      operation: 'shopify.refund.create', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, idempotencyKey: 'ac_AAAAAAAAAAAAAAAAAAAAAA:1',
      args: { orderId: ORDER(9001), lines: [{ lineItemId, quantity: 1 }], amount: { minor: 1245, currency: 'USD' }, restock, ...(restock ? { restockLocationId: PLACE(601) } : {}), notifyCustomer: false },
    })
    const logged = () => vi.mocked(console.log).mock.calls.map(c => JSON.parse(c[0] as string) as Record<string, unknown>).filter(l => l.event === 'hub_lookup_refused')
    return { ...w, refund, logged }
  }

  it.each([false, true])('with a processed return holding the item names that return, and nothing goes out (restock %s)', async restock => {
    const w = refused()
    await w.process()
    const r = await w.refund(restock)
    expect(refusal(r)).toBe('return_processed')
    expect(errorOf(r).step).toBe('lookup BAD_REQUEST')
    expect(w.fake.refunds).toEqual([])
    expect(w.fake.documentErrors).toEqual([])
  })

  it('claims no return when none was processed, when it holds another item, or when the returns can\'t be read', async () => {
    const waiting = refused()
    expect(refusal(await waiting.refund())).toBe('refund_refused')
    const other = refused()
    await other.process()
    expect(refusal(await other.refund(false, 'gid://shopify/LineItem/90012'))).toBe('refund_refused')
    for (const fault of ['broken_body', 'throttle'] as const) {
      const unread = refused()
      await unread.process()
      unread.fake.faults['shopify.order.processed_return_lines'] = fault
      expect(refusal(await unread.refund()), fault).toBe('refund_refused')
      expect(unread.fake.refunds).toEqual([])
    }
  })

  it('is the same refusal when the whole answer is refused', async () => {
    const w = refused(b => { b.data = null; b.errors = [{ message: CANARY, extensions: { code: 'BAD_REQUEST' } }] })
    await w.process()
    expect(refusal(await w.refund())).toBe('return_processed')
  })

  it.each([['a server fault', 'INTERNAL_SERVER_ERROR'], ['a missing permission', 'ACCESS_DENIED'], ['an error with no code', null], ['a query of ours that doesn\'t validate', 'GRAPHQL_VALIDATION_FAILED'], ['one that doesn\'t parse', 'GRAPHQL_PARSE_FAILED']])('%s is no refusal of the refund, and asks nothing more', async (_, code) => {
    const w = refused(b => partly(b, code))
    await w.process()
    const before = w.fake.reads.length
    expect(await w.refund()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(w.fake.reads).toHaveLength(before + 1)
    expect(w.fake.refunds).toEqual([])
  })

  it('the log names the field Shopify refused, in our own words only: no id, value or message', async () => {
    const w = refused()
    await w.refund()
    expect(w.logged()).toEqual([{ event: 'hub_lookup_refused', accountId: SHOPIFY_WRITE_ACCOUNT, tool: 'shopify.refund.create', step: 'BAD_REQUEST', path: 'order.suggestedRefund' }])
    for (const [path, said] of [
      [['lineItems', 0, 'title'], 'lineItems.0.title'],
      [['order', CANARY, 'gid://shopify/Order/9001', 17378652979456, { id: 1 }], 'order._._._._'],
      [Array.from({ length: 200 }, () => 'order'), 'order.'.repeat(20)],
    ] as const) {
      vi.mocked(console.log).mockClear()
      await refused(b => partly(b, 'BAD_REQUEST', [...path])).refund()
      const line = w.logged()[0]!
      expect(line.path).toBe(said)
      expect(line.path).toMatch(/^[A-Za-z0-9_.]{1,120}$/)
      expect(JSON.stringify(vi.mocked(console.log).mock.calls)).not.toContain(CANARY)
    }
  })
})

describe('a closed return', () => {
  it('with units left is processed when Shopify takes it', async () => {
    const w = world()
    w.named('#9001-R1').status = 'CLOSED'
    expect(await w.process()).toMatchObject({ ok: true })
    expect(w.named('#9001-R1').lines.every(l => l.processed === l.quantity)).toBe(true)
  })

  it('that Shopify refuses says it may need reopening, and an open one refused stays a plain refusal', async () => {
    const w = world()
    w.named('#9001-R1').status = 'CLOSED'
    w.fake.faults['shopify.return.process'] = 'refuse'
    expect(refusal(await w.process())).toBe('return_closed')
    w.named('#9001-R1').status = 'OPEN'
    expect(refusal(await w.process())).toBeNull()
    expect(w.named('#9001-R1').restocked).toEqual([])
  })
})
