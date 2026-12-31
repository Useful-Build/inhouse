// Stage 1 M3-C on the test build: routes 150 and 151, the ceiling, through the real Worker and its
// access matrix.
// It would fail if:
//  - a member read or changed the ceiling, or an admin couldn't change it;
//  - Shopify's tool list (route 152) wasn't readable by a member, offered a member the edit, or
//    showed a write's state other than the ceiling's;
//  - an admin's change didn't land at its `rev`, a stale one changed anything, or a change left no line;
//  - lowering a value didn't raise `lowered_rev`, or raising one did;
//  - the Slack channel list didn't say whether posting is on, or showed a limit other than the smaller of the alerts
//    grant's own (50 a day) and the ceiling's daily maximum.
import type { APIRequestContext } from '@playwright/test'
import { expect, test } from '@playwright/test'
import { actor, call, expectConflict, expectError } from './kit.ts'
import { auditAfter, auditMax, readSql } from './db.ts'
import { hook } from './fakes-kit.ts'

test.describe.configure({ mode: 'serial' })

const admin = actor('admin')
const member = actor('memberA')
/** An operation no other spec turns on, so this one's changes can't meet another's. */
const OP = 'shopify.draft_order.create'
const POST = 'slack.channel.post'
const values = (o: Record<string, unknown> = {}) => ({ enabled: true, perDayMax: 50, unitsMax: 1, bulkThreshold: 5, batchMax: 500, ...o })

/** Both operations back off (the hook's own write, which applies whatever the row's rev). */
async function off(request: APIRequestContext) {
  for (const operation of [OP, POST]) {
    const r = await hook(request, { op: 'ceiling', operation, enabled: false, perDayMax: 50 })
    expect(r.status, r.text).toBe(200)
  }
}
test.beforeAll(async ({ request }) => { await off(request) })
test.afterAll(async ({ request }) => { await off(request) })

/** The operation's row as route 150 shows it to `who`. */
async function rowOf(request: APIRequestContext, operation: string, who = admin) {
  const r = await call(request, who, 'GET', '/api/ceiling')
  expect(r.status, r.text).toBe(200)
  return (r.json.items as { operation: string; rev: number | null; enabled: boolean; perDayMax: number }[]).find(i => i.operation === operation)!
}
const put = (request: APIRequestContext, who: ReturnType<typeof actor>, operation: string, body: unknown) =>
  call(request, who, 'PUT', `/api/ceiling/${operation}`, { json: body })

test('admins read every operation, each offered the edit; a member is refused', async ({ request }) => {
  const forAdmin = await call(request, admin, 'GET', '/api/ceiling')
  expect(forAdmin.status, forAdmin.text).toBe(200)
  expect(forAdmin.json).toMatchObject({ can: { edit: true } })
  const ops = (forAdmin.json.items as { operation: string }[]).map(i => i.operation)
  expect(ops).toEqual(expect.arrayContaining([OP, POST, 'shopify.order.tag_add', 'shopify.order.tag_remove']))
  expectError(await call(request, member, 'GET', '/api/ceiling'), 403, 'forbidden')
})

test("Shopify's tool list: a member and an admin read each write's state, and only the admin may switch one", async ({ request }) => {
  const LIST = '/api/tools/shopify/tools'
  type List = { writes: { operation: string; enabled: boolean }[]; can: { edit: boolean } }
  const read = async (who: ReturnType<typeof actor>) => {
    const r = await call(request, who, 'GET', LIST)
    expect(r.status, r.text).toBe(200)
    return r.json as unknown as List
  }
  const forAdmin = await read(admin)
  const forMember = await read(member)
  expect(forAdmin.can.edit).toBe(true)
  expect(forMember.can.edit).toBe(false)
  // An admin's switch is the state a member then reads; the member's own switch is refused.
  const start = await rowOf(request, OP, admin)
  const on = await put(request, admin, OP, { ...values(), ifRev: start.rev })
  expect(on.status, on.text).toBe(200)
  expect((await read(member)).writes.find(w => w.operation === OP)?.enabled).toBe(true)
  expectError(await put(request, member, OP, { ...values({ enabled: false }), ifRev: on.json.rev }), 403, 'forbidden')
  expect((await read(member)).writes.find(w => w.operation === OP)?.enabled).toBe(true)
  await off(request)
})

test('an Admin sets Always allow for a change that can take it, a Member reads it and is refused it, and one that always asks refuses it', async ({ request }) => {
  const always = async (operation: string, who = admin) => {
    const r = await call(request, who, 'GET', '/api/tools/shopify/tools')
    expect(r.status, r.text).toBe(200)
    return (r.json.writes as { operation: string; always: boolean }[]).find(w => w.operation === operation)!.always
  }
  const start = await rowOf(request, OP)
  expectError(await put(request, member, OP, { ...values(), always: true, ifRev: start.rev }), 403, 'forbidden')
  const on = await put(request, admin, OP, { ...values(), always: true, ifRev: start.rev })
  expect(on.status, on.text).toBe(200)
  expect(await always(OP, member)).toBe(true)
  expectError(await put(request, member, OP, { ...values(), always: false, ifRev: on.json.rev }), 403, 'forbidden')
  expect(await always(OP)).toBe(true)
  const back = await put(request, admin, OP, { ...values(), always: false, ifRev: on.json.rev })
  expect(back.status, back.text).toBe(200)
  expect(await always(OP)).toBe(false)
  for (const operation of ['shopify.refund.create', 'shopify.inventory.reduce', 'shopify.product.pause_selling', 'shopify.order.hold', 'shopify.order.cancel']) {
    const { rev } = await rowOf(request, operation)
    expectError(await put(request, admin, operation, { ...values(), always: true, ifRev: rev }), 400, 'invalid')
    expect((await rowOf(request, operation)).rev, operation).toBe(rev)
  }
  await off(request)
})

test('a member is refused a change, and nothing changes', async ({ request }) => {
  const before = await rowOf(request, OP)
  expectError(await put(request, member, OP, { ...values(), ifRev: before.rev }), 403, 'forbidden')
  expect(await rowOf(request, OP)).toEqual(before)
})

test('an Admin changes one operation at its rev; a stale rev changes nothing; each change has its line', async ({ request }) => {
  const { memberId } = (await call(request, admin, 'GET', '/api/me')).json as { memberId: string }
  const start = await rowOf(request, OP)
  const mark = auditMax()
  const on = await put(request, admin, OP, { ...values({ perDayMax: 40 }), ifRev: start.rev })
  expect(on.status, on.text).toBe(200)
  expect(on.json).toMatchObject({ operation: OP, enabled: true, perDayMax: 40, rev: start.rev! + 1, updatedBy: memberId })
  const stale = expectConflict(await put(request, admin, OP, { ...values({ enabled: false }), ifRev: start.rev }))
  expect(stale).toMatchObject({ enabled: true, perDayMax: 40, rev: start.rev! + 1 })
  expect(await rowOf(request, OP)).toMatchObject({ enabled: true, perDayMax: 40 })
  const back = await put(request, admin, OP, { ...values({ enabled: false }), ifRev: on.json.rev })
  expect(back.status, back.text).toBe(200)
  const lines = auditAfter(mark).filter(l => l.action === 'ceiling.changed')
  expect(lines.map(l => [l.actor_id, JSON.parse(l.args_json).operation, JSON.parse(l.args_json).new.enabled, JSON.parse(l.args_json).new.perDayMax])).toEqual([[memberId, OP, true, 40], [memberId, OP, false, values({ enabled: false }).perDayMax]])
})

test('lowering a value raises lowered_rev; raising one does not', async ({ request }) => {
  const lowered = () => readSql<{ lowered_rev: number }>('SELECT lowered_rev FROM permission_ceiling WHERE operation = ?', OP)[0]!.lowered_rev
  let row = await rowOf(request, OP)
  const step = async (v: Record<string, unknown>) => {
    const r = await put(request, admin, OP, { ...values(v), ifRev: row.rev })
    expect(r.status, r.text).toBe(200)
    row = await rowOf(request, OP)
  }
  await step({ perDayMax: 40 })
  const base = lowered()
  await step({ perDayMax: 45 })
  expect(lowered()).toBe(base)
  await step({ perDayMax: 30 })
  expect(lowered()).toBe(base + 1)
  await step({ perDayMax: 30, enabled: false })
  expect(lowered()).toBe(base + 2)
})

test("the Slack channel list says whether posting is on, with the smaller of the grant's and the ceiling's daily limit", async ({ request }) => {
  const posting = async () => (await call(request, member, 'GET', '/api/notify/channels')).json.posting
  expect(await posting()).toEqual({ on: false })
  let rev = (await rowOf(request, POST)).rev
  for (const [perDayMax, shown] of [[30, 30], [200, 50]] as const) {
    const r = await put(request, admin, POST, { ...values({ perDayMax }), ifRev: rev })
    expect(r.status, r.text).toBe(200)
    rev = r.json.rev
    expect(await posting(), String(perDayMax)).toEqual({ on: true, perDay: shown })
  }
  const r = await put(request, admin, POST, { ...values({ enabled: false }), ifRev: rev })
  expect(r.status, r.text).toBe(200)
  expect(await posting()).toEqual({ on: false })
})
