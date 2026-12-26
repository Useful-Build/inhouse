// A Stop that lands between a write call's admission and its store, when the change needs no card. Ways it can fail:
//  1. it is stored approved after the Stop, so it goes out (one record, or several, which are stored as a list);
//     The last read before the write counts too, and it isn't the details' (the brand's time zone, for the grant's day);
//  2. nobody can say whether the turn still runs, and it is stored anyway.
import { env } from 'cloudflare:workers'
import { beforeEach, expect, it } from 'vitest'
import { FakeBrandAgentRpc } from '../do/brand-agent/testing/fake-brand-agent-rpc.ts'
import type { RunGrant } from '../do/brand-agent/tokens.ts'
import { ASKER, HUB_FACTS, fresh, tagGrant, world } from '../outbox/test-support.ts'
import { ceiling } from '../permissions/test-support.ts'
import { callAction } from './actions.ts'

const db = env.DB
const T0 = 1_800_000_000_000
const GRANT: RunGrant = {
  turnId: 't_over', runId: 'r_over', chatId: 'c_over', memberId: ASKER, sessionId: '00000000-0000-4000-8000-0000000000e1', model: 'claude-sonnet-5-6',
  sideModel: 'claude-haiku-5-5', expiresAtMs: T0 + 3_600_000,
}

beforeEach(async () => {
  await world(db)
  await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 5 })
  await tagGrant(db, { unitsMax: 5 })
})

function setup() {
  const rpc = new FakeBrandAgentRpc()
  rpc.admitActionAnswer = () => ({ toolUseId: fresh('toolu'), turnId: GRANT.turnId, runId: GRANT.runId, chatId: GRANT.chatId, ownerId: ASKER, jobId: null, replay: false })
  rpc.askWaitAnswer = { wait: false, why: 'busy' }
  rpc.askTurnLiveAnswer = true
  rpc.hubAccountsAnswer = [...HUB_FACTS]
  const call = (orders: readonly number[], d1: D1Database = db) => callAction(GRANT, 'shopify_order_tag_add', { orderIds: orders.map(o => `gid://shopify/Order/${o}`), tags: ['vip'] },
    { db: d1, rpc, now: () => T0, requestId: () => fresh('req'), log: () => {}, sleep: async () => {} })
  return { rpc, call }
}
const stored = async () => (await db.prepare('SELECT (SELECT COUNT(*) FROM outbox_actions) + (SELECT COUNT(*) FROM permission_uses) AS n').first<number>('n'))!

it.each([['one order', [1]], ['two orders', [1, 2]]])('a Stop while the details are read stores nothing (%s)', async (_name, orders) => {
  const { rpc, call } = setup()
  rpc.cardFacts = async () => {
    rpc.askTurnLiveAnswer = false
    return null
  }
  expect((await call(orders)).structuredContent).toMatchObject({ error: 'turn_over' })
  expect(await stored()).toBe(0)
  expect(rpc.calls.map(c => c.method)).not.toContain('poke')
  // Still running, the same call is stored approved.
  const still = setup()
  expect((await still.call(orders)).structuredContent).toMatchObject({ status: 'approved' })
})

it.each([['one order', [1]], ['two orders', [1, 2]]])('a Stop while the time zone is read stores nothing (%s)', async (_name, orders) => {
  const { rpc, call } = setup()
  let read = 0
  const slow = {
    batch: (s: D1PreparedStatement[]) => db.batch(s),
    prepare: (q: string) => {
      if (q.includes("'g:tz'")) {
        read++
        rpc.askTurnLiveAnswer = false
      }
      return db.prepare(q)
    },
  } as unknown as D1Database
  expect((await call(orders, slow)).structuredContent).toMatchObject({ error: 'turn_over' })
  expect(read).toBe(1)
  expect(await stored()).toBe(0)
  expect(rpc.calls.map(c => c.method)).not.toContain('poke')
})

it('when nobody can say whether the turn still runs, the call fails and nothing is stored', async () => {
  const { rpc, call } = setup()
  rpc.askTurnLiveAnswer = () => { throw new Error('the object was reset') }
  await expect(call([1])).rejects.toThrow('the object was reset')
  expect(await stored()).toBe(0)
})
