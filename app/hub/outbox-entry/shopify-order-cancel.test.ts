// Cancelling an order, through the shared write core against the fake write upstream. Ways it can go wrong, written first:
// - a cancel refunds: an argument, a default or the document asks Shopify for money back;
// - the customer is emailed when nobody asked for it;
// - an order cancelled already is cancelled again, or a second try after an unclear send sends again;
// - Shopify's "job queued" reads as done, or as nothing sent;
// - an unclear send (a 5xx, a deadline, a job still running) is never looked at again, or is sent again to find out;
// - the reads go on after the store was paused.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AccountStatus, HubResult } from '../index/contract'
import { ok } from '../index/errors'
import { START_MS } from '../signin/testing/kit'
import { READ_BACK_WAITS_MS } from '../packs/ecommerce-shopify/write/core'
import { NO_REFUND } from '../packs/ecommerce-shopify/write/ops/order-cancel'
import { SHOPIFY_WRITE_ACCOUNT } from '../packs/ecommerce-shopify/write/provider'
import { errorOf, writeAccountStatus, writeCore } from '../packs/ecommerce-shopify/write/testing/kit'
import { createShopifyWriteUpstream, SHOPIFY_WRITE_SHOP } from '../../test/upstreams/shopify/write/server'
import { settingRefusalOf } from '../../shared/setting-refusal'

const ORDER = (n: number) => `gid://shopify/Order/${n}`
const EXPECT = { connectedAtMs: START_MS, shop: SHOPIFY_WRITE_SHOP }
const VERSION = { 'X-Shopify-API-Version': '2026-10' }
const UNFINISHED = { ok: false, error: { code: 'upstream_unavailable', message: 'upstream unavailable: cancel not finished' }, sent: 'unknown' }

beforeEach(() => void vi.spyOn(console, 'log').mockImplementation(() => {}))
afterEach(() => vi.restoreAllMocks())

function world(status: () => Promise<HubResult<AccountStatus>> = async () => ok(writeAccountStatus())) {
  const fake = createShopifyWriteUpstream()
  const waits: number[] = []
  const core = writeCore(fake, { wait: async ms => void waits.push(ms), accountStatus: status })
  const cancel = (args: Record<string, unknown> = {}, order = 9001) =>
    core.run({ operation: 'shopify.order.cancel', accountId: SHOPIFY_WRITE_ACCOUNT, expect: EXPECT, args: { orderId: ORDER(order), reason: 'customer', restock: true, ...args } })
  const sends = () => fake.writes.filter(w => w.operation === 'shopify.order.cancel')
  const reads = () => fake.reads.filter(r => r.operation === 'shopify.order.cancel_state').length
  /** Answers the cancel mutation itself; `run` lets the fake take it first, as a store that did the work and then failed to say so. */
  const answerSend = (answer: () => Response, run: boolean) => {
    const inner = fake.fetch
    fake.fetch = async q => {
      if (!(await q.clone().text()).includes('orderCancel(')) return inner(q)
      if (run) await inner(q)
      else fake.writes.push({ operation: 'shopify.order.cancel', variables: {}, outcome: 'succeed' })
      return answer()
    }
  }
  return { fake, core, waits, cancel, sends, reads, answerSend }
}

describe('a cancel', () => {
  it('is done once the order reads as cancelled: one lookup, one send, one read back', async () => {
    const w = world()
    expect(await w.cancel()).toEqual({ ok: true, value: { ref: 'order 9001 cancelled, no refund, items restocked' } })
    expect(w.sends().map(s => s.variables)).toEqual([{ orderId: ORDER(9001), reason: 'CUSTOMER', restock: true, notifyCustomer: false, refundMethod: { originalPaymentMethodsRefund: false } }])
    expect(w.fake.requests.flatMap(q => q.operation ?? [])).toEqual(['OrderCancelState', 'OrderCancel', 'OrderCancelState'])
    expect(w.fake.cancels).toEqual([{ orderId: ORDER(9001), reason: 'CUSTOMER', restock: true, notifyCustomer: false, refunded: false, readsLeft: 0 }])
    expect(w.fake.documentErrors).toEqual([])
  })

  it('emails the customer only when asked to, and says so', async () => {
    const w = world()
    await w.cancel({ restock: false })
    expect(await w.cancel({ notifyCustomer: false }, 9002)).toMatchObject({ ok: true })
    expect(await w.cancel({ notifyCustomer: true, restock: false, reason: 'fraud' }, 9003)).toEqual({ ok: true, value: { ref: 'order 9003 cancelled, no refund, nothing restocked, Shopify asked to email the customer' } })
    expect(w.sends().map(s => s.variables.notifyCustomer)).toEqual([false, false, true])
  })

  it('never asks for a refund, whatever it is asked: the method is Shopify\'s "no refund" every time, and an argument that names one is refused unsent', async () => {
    const w = world()
    let order = 9201
    for (const reason of ['customer', 'inventory', 'fraud', 'declined', 'staff', 'other']) {
      for (const restock of [true, false]) {
        for (const notifyCustomer of [true, false, undefined]) {
          expect(await w.cancel({ reason, restock, ...(notifyCustomer === undefined ? {} : { notifyCustomer }) }, order++)).toMatchObject({ ok: true })
        }
      }
    }
    expect(w.sends().length).toBe(36)
    for (const s of w.sends()) {
      expect(s.variables.refundMethod).toEqual(NO_REFUND)
      expect(Object.keys(s.variables).sort()).toEqual(['notifyCustomer', 'orderId', 'reason', 'refundMethod', 'restock'])
    }
    expect(NO_REFUND).toEqual({ originalPaymentMethodsRefund: false })
    expect(w.fake.cancels.some(c => c.refunded)).toBe(false)
    expect(w.fake.documentErrors).toEqual([])

    const before = w.fake.requests.length
    for (const extra of [{ refund: true }, { refund: false }, { refundMethod: { originalPaymentMethodsRefund: true } }, { refundMethod: NO_REFUND }, { storeCreditRefund: {} }, { amount: { minor: 100, currency: 'USD' } }, { staffNote: 'x' }]) {
      expect(await w.cancel(extra, 9100), JSON.stringify(extra)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    for (const bad of [{ reason: 'late' }, { restock: undefined }, { restock: 'yes' }, { notifyCustomer: 'no' }, { orderId: 'gid://shopify/DraftOrder/1' }, { orderIds: [ORDER(9001)] }]) {
      expect(await w.cancel(bad, 9100), JSON.stringify(bad)).toMatchObject({ ok: false, error: { code: 'invalid_args' }, sent: 'no' })
    }
    expect(w.fake.requests.length).toBe(before)
  })
})

describe('what stops it before the send', () => {
  it('an order cancelled already is refused as that, and nothing is sent', async () => {
    const w = world()
    expect(await w.cancel()).toMatchObject({ ok: true })
    const again = await w.cancel({ restock: false, notifyCustomer: true })
    expect(again).toMatchObject({ ok: false, sent: 'no' })
    expect(settingRefusalOf(errorOf(again).code, errorOf(again).message)).toBe('already_cancelled')
    expect(w.sends().length).toBe(1)
  })

  it('an order the store doesn\'t have is refused, and not as cancelled', async () => {
    const w = world()
    const r = await w.cancel({}, 4242)
    expect(r).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request: not_found' }, sent: 'no' })
    expect(settingRefusalOf(errorOf(r).code, errorOf(r).message)).toBeNull()
    expect(w.sends()).toEqual([])
  })

  it.each([
    ['another order', { order: { id: ORDER(9002), cancelledAt: null } }],
    ['no cancelledAt', { order: { id: ORDER(9001) } }],
    ['an empty cancelledAt', { order: { id: ORDER(9001), cancelledAt: '' } }],
  ])('a lookup answered with %s doesn\'t read: nothing is sent', async (_name, data) => {
    const w = world()
    const inner = w.fake.fetch
    w.fake.fetch = async q => ((await q.clone().text()).includes('OrderCancelState') ? Response.json({ data }, { headers: VERSION }) : inner(q))
    expect(await w.cancel()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'no' })
    expect(w.sends()).toEqual([])
  })
})

describe('Shopify only queues a cancel', () => {
  it('a job still running at the first reads is done when the order shows it, after the waits between', async () => {
    const w = world()
    w.fake.cancelJobReads = 2
    expect(await w.cancel()).toEqual({ ok: true, value: { ref: 'order 9001 cancelled, no refund, items restocked' } })
    expect(w.waits).toEqual(READ_BACK_WAITS_MS)
    expect([w.sends().length, w.reads()]).toEqual([1, 1 + READ_BACK_WAITS_MS.length])
  })

  it('a job that hasn\'t finished by the last read is unclear, never done and never sent: no; the next try reads it, and sends nothing', async () => {
    const w = world()
    w.fake.cancelJobReads = READ_BACK_WAITS_MS.length
    expect(await w.cancel()).toEqual(UNFINISHED)
    expect([w.sends().length, w.reads()]).toEqual([1, 1 + READ_BACK_WAITS_MS.length])
    // The job has run by now: a second try finds the order cancelled.
    const again = await w.cancel()
    expect(settingRefusalOf(errorOf(again).code, errorOf(again).message)).toBe('already_cancelled')
    expect(w.sends().length).toBe(1)
  })

  it('a 5xx on a send that Shopify took is settled by reading the order: done, and sent once', async () => {
    const w = world()
    w.answerSend(() => new Response('bad gateway', { status: 502 }), true)
    expect(await w.cancel({ restock: false })).toEqual({ ok: true, value: { ref: 'order 9001 cancelled, no refund, nothing restocked' } })
    expect(w.sends().length).toBe(1)
  })

  it('a 5xx on a send that never landed stays unclear: read, never sent again', async () => {
    const w = world()
    w.answerSend(() => new Response('bad gateway', { status: 502 }), false)
    expect(await w.cancel()).toMatchObject({ ok: false, error: { code: 'upstream_unavailable' }, sent: 'unknown' })
    expect([w.sends().length, w.reads()]).toEqual([1, 1 + READ_BACK_WAITS_MS.length])
    expect(w.fake.cancels).toEqual([])
  })

  it.each([
    ['a job beside an error', { job: { id: 'gid://shopify/Job/1', done: false }, orderCancelUserErrors: [{ field: ['orderId'], message: 'no', code: 'INVALID' }] }],
    ['Shopify\'s internal error', { job: null, orderCancelUserErrors: [{ field: null, message: 'oops', code: 'INTERNAL_ERROR' }] }],
    ['an error with no code', { job: null, orderCancelUserErrors: [{ field: ['orderId'], message: 'no' }] }],
    ['no job and no error', { job: null, orderCancelUserErrors: [] }],
    ['a job said to be done', { job: { id: 'gid://shopify/Job/1', done: true }, orderCancelUserErrors: [] }],
    ['no payload', null],
  ])('an answer with %s proves nothing: unclear until the order is read', async (_name, orderCancel) => {
    const w = world()
    w.answerSend(() => Response.json({ data: { orderCancel } }, { headers: VERSION }), false)
    expect(await w.cancel()).toEqual(UNFINISHED)
    expect(w.reads()).toBe(1 + READ_BACK_WAITS_MS.length)
  })

  it('a cancel Shopify refuses is sent: no, with no read after it', async () => {
    const w = world()
    w.fake.faults['shopify.order.cancel'] = 'refuse'
    expect(await w.cancel()).toEqual({ ok: false, error: { code: 'upstream_rejected', message: 'upstream rejected the request' }, sent: 'no' })
    expect([w.sends().length, w.reads(), w.waits.length]).toEqual([1, 1, 0])
  })

  it('a read answered for another order settles nothing', async () => {
    const w = world()
    const inner = w.fake.fetch
    let sent = false
    w.fake.fetch = async q => {
      const text = await q.clone().text()
      if (text.includes('orderCancel(')) sent = true
      return sent && text.includes('OrderCancelState') ? Response.json({ data: { order: { id: ORDER(9002), cancelledAt: '2026-01-01T00:00:00Z' } } }, { headers: VERSION }) : inner(q)
    }
    expect(await w.cancel()).toEqual(UNFINISHED)
  })

  it('a store paused after the send is not read: the send stays unclear', async () => {
    let paused = false
    const w = world(async () => ok(writeAccountStatus({ paused })))
    w.fake.cancelJobReads = 1
    const inner = w.fake.fetch
    w.fake.fetch = async q => {
      const isSend = (await q.clone().text()).includes('orderCancel(')
      const r = await inner(q)
      if (isSend) paused = true
      return r
    }
    expect(await w.cancel()).toEqual(UNFINISHED)
    expect([w.sends().length, w.reads()]).toEqual([1, 1])
  })

  it('a read that fails ends the reading: the send stays unclear', async () => {
    const w = world()
    w.fake.cancelJobReads = 1
    const inner = w.fake.fetch
    let stateReads = 0
    w.fake.fetch = async q => ((await q.clone().text()).includes('OrderCancelState') && ++stateReads === 2 ? new Response('down', { status: 503 }) : inner(q))
    expect(await w.cancel()).toEqual(UNFINISHED)
    expect(stateReads).toBe(2)
  })
})
