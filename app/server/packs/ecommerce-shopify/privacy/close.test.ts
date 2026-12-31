// Route 94, `POST /api/ops/privacy-requests/:id/close` (P8a F2), the handler on the real D1 stores. The access row
// (release only, class open) is proven by the matrix oracle (auth/matrix.test.ts) and the e2e kit's case. Ways it can
// fail: an unknown or malformed id answers anything but 404 or writes a line; a close answers without clearing the
// request; a second close writes a second line; an erasure leaves the customer's id in the access log of customer
// details, or a close clears an id it has no business with (another customer's, or any for a data request).
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openStores } from '../../../db/stores.ts'
import { ctx, lastLineId, reqId } from '../../../db/test-support.ts'
import type { Principal } from '../../../auth/index.ts'
import type { HandlerContext } from '../../../routes.ts'
import { readCustomerDetails, recordCustomerRead } from '../../../db/customer-reads.ts'
import { closePrivacyRequest } from './close.ts'
import { privacyRequestStore } from './store.ts'

const db = env.DB
const stores = openStores(env)
const release = (): Principal => ({ kind: 'service', name: 'release', requestId: reqId() })
const call = async (id: string) => {
  const { c } = ctx(stores, release(), { method: 'POST', path: `/api/ops/privacy-requests/${id}/close`, params: { id } })
  const res = await closePrivacyRequest({ ...c, env, ctx: {} as ExecutionContext } as HandlerContext)
  return { status: res.status, body: await res.json() }
}
let mark = 0
beforeEach(async () => {
  await db.batch([db.prepare('DELETE FROM privacy_requests'), db.prepare('DELETE FROM customer_data_reads')])
  mark = await lastLineId(db)
})
const actions = async () => (await db.prepare('SELECT action FROM audit_log WHERE id > ? ORDER BY id').bind(mark).all<{ action: string }>()).results.map(r => r.action)

describe('route 94', () => {
  it('closes an open request once: closed, then already_closed, one privacy.closed line', async () => {
    const { id } = await privacyRequestStore(db).record(
      { webhookId: 'wh-close-1', bodySha256: 'c'.repeat(64), topic: 'customers/redact', parsed: { shopId: 1, customerId: '42', orderIds: [7], dataRequestId: null } }, { nowMs: 1_800_000_000_000, requestId: 'req-rec' },
    )
    mark = await lastLineId(db)
    expect(await call(id)).toEqual({ status: 200, body: { result: 'closed' } })
    expect(await call(id)).toEqual({ status: 200, body: { result: 'already_closed' } })
    expect(await actions()).toEqual(['privacy.closed'])
    expect(await db.prepare('SELECT status, customer_id, order_ids_json FROM privacy_requests WHERE id = ?').bind(id).first()).toEqual({ status: 'closed', customer_id: null, order_ids_json: null })
  })
  it('an unknown or malformed id is 404 and writes no line', async () => {
    for (const id of ['pr_AAAAAAAAAAAAAAAAAAAAAA', 'nope', 'pr_short']) expect((await call(id)).status, id).toBe(404)
    expect(await actions()).toEqual([])
  })
})

describe('the access log of customer details, when a request closes', () => {
  const read = (customerId: string) => recordCustomerRead(db, { atMs: 1_800_000_000_000, memberId: 'm_reader', chatId: `c_read_${customerId}`, turnId: 't_read', tool: 'customer_lookup', customerId })
  const logged = async () => (await db.prepare('SELECT chat_id, customer_id FROM customer_data_reads ORDER BY id').all()).results
  const request = async (topic: 'customers/redact' | 'shop/redact' | 'customers/data_request', customerId: string | null) => (await privacyRequestStore(db).record(
    { webhookId: `wh-log-${topic}`, bodySha256: 'd'.repeat(64), topic, parsed: { shopId: 1, customerId, orderIds: null, dataRequestId: topic === 'customers/data_request' ? '9' : null } }, { nowMs: 1_800_000_000_000, requestId: 'req-rec' },
  )).id
  beforeEach(async () => {
    await read('42')
    await read('43')
  })

  it("a customer's erasure clears their id and no one else's; the lines stay, so their tasks still count as having read", async () => {
    expect((await call(await request('customers/redact', '42'))).body).toEqual({ result: 'closed' })
    expect(await logged()).toEqual([{ chat_id: 'c_read_42', customer_id: null }, { chat_id: 'c_read_43', customer_id: '43' }])
    expect(await readCustomerDetails(db, 'c_read_42')).toBe(true)
  })
  it("a shop's erasure clears every id", async () => {
    expect((await call(await request('shop/redact', null))).body).toEqual({ result: 'closed' })
    expect(await logged()).toEqual([{ chat_id: 'c_read_42', customer_id: null }, { chat_id: 'c_read_43', customer_id: null }])
  })
  it('a data request clears none: it asks what is held, not to erase it', async () => {
    expect((await call(await request('customers/data_request', '42'))).body).toEqual({ result: 'closed' })
    expect(await logged()).toEqual([{ chat_id: 'c_read_42', customer_id: '42' }, { chat_id: 'c_read_43', customer_id: '43' }])
  })
  it('a second close of the same request clears nothing new', async () => {
    const id = await request('customers/redact', '42')
    await call(id)
    await read('42')
    expect((await call(id)).body).toEqual({ result: 'already_closed' })
    expect((await logged()).at(-1)).toEqual({ chat_id: 'c_read_42', customer_id: '42' })
  })
})
