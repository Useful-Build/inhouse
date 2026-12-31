// An Admin's Always allow for a Shopify change, set on its page (route 151), on real D1: through the ceiling's store, the
// outbox, the claim and the send. Ways it can fail, written down first:
//  1. a change set to Always allow still makes a card, for a chat, for a routine or on another scope (other tags), or its
//     send is refused at the claim;
//  2. a change that always asks (its effects) can be set to it, or runs without a card when such a grant is forged;
//  3. more records at once than the bulk threshold, or a day past the limit, goes out without a card;
//  4. it outlives what should end it: Ask first, Block, a store connected anew; or a change of limits ends it;
//  5. setting it back to Ask first ends a person's own auto-approval, or a person's smaller one makes them ask sooner;
//  6. a stale change, or one by someone no longer an Admin, moves it; or it lands without its audit line;
//  7. it's listed under Settings > Auto-approvals, where it doesn't belong;
//  8. an Admin whose brand has never proposed a change is told the store isn't connected.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { UpdateCeilingInput } from '../../shared/contract/ceiling.ts'
import { ECOMMERCE_SHOPIFY } from '../../shared/packs/ecommerce-shopify/pack.ts'
import { putCeiling } from '../api/ceiling.ts'
import { ceilingStore } from '../api/ceiling-store.ts'
import { connectorAccountStore } from '../db/connector-accounts.ts'
import { openStores } from '../db/stores.ts'
import { ctx, lastLineId, linesSince, personPrincipal } from '../db/test-support.ts'
import { permissionStore } from '../permissions/grants.ts'
import { ANY_SCOPE, POLICY_REV } from '../permissions/policy.ts'
import { ceiling, insertGrant, person, routineRow } from '../permissions/test-support.ts'
import { sendAction } from './dispatch.ts'
import { ADMIN, ASKER, SHOP_GEN, fakeHub, fresh, notices, outbox, requestCtx, rowOf, tagArgs, tagGrant, world } from './test-support.ts'
import type { OutboxRequestCtx } from './types.ts'

const db = env.DB
const NOW = 1_800_000_000_000
const TAG = 'shopify.order.tag_add'
const at = (actorId = ADMIN) => ({ actorId, requestId: fresh('req'), nowMs: NOW })
const LIMITS = { perDayMax: 50, unitsMax: 10, bulkThreshold: 5, batchMax: 500 }
const store = () => ceilingStore({ db })
const row = async (operation: string = TAG) => (await store().list()).find(r => r.operation === operation)!
const set = async (o: Partial<Omit<UpdateCeilingInput, 'ifRev'>> = {}, actorId = ADMIN) =>
  store().set({ operation: TAG, enabled: true, ...LIMITS, ...o, ifRev: (await row()).rev }, at(actorId))
const ask = (order: number, o: Partial<OutboxRequestCtx> = {}, args: unknown = tagArgs(order)) =>
  outbox(db, () => NOW).request(requestCtx({ nowMs: NOW, ...o }), { operation: TAG, args }, { mode: 'tool' })
const orders = (n: number) => ({ orderIds: Array.from({ length: n }, (_, i) => `gid://shopify/Order/${100 + i}`), tags: ['vip'] })

beforeEach(async () => {
  await world(db)
  await ceiling(db, TAG, { enabled: true, loweredRev: 1, ...LIMITS })
})

describe('set to Always allow', () => {
  it("runs a member's call on any tags without a card, and the send goes out; before it, the same call asks (failure 1)", async () => {
    expect((await ask(1)).outcome).toBe('waiting')
    expect(await set({ always: true })).toMatchObject({ ok: { always: true, enabled: true } })
    for (const [n, tag] of [[2, 'vip'], [3, 'rush']] as const) {
      const r = await ask(n, {}, tagArgs(n, tag))
      if (r.outcome !== 'approved') throw new Error(`expected it to run, got ${r.outcome}`)
      const hub = fakeHub(db, () => 'ok')
      await sendAction(r.action.id, { db, nowMs: NOW, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
      expect((await rowOf(db, r.action.id))?.state).toBe('sent')
      expect(hub.calls.map(c => c.violation)).toEqual([null])
    }
  })

  it("runs a routine's call too, claimed and sent, whatever its instruction (failure 1)", async () => {
    await set({ always: true })
    await routineRow(db, { id: 'rt_permAlwaysAAAAAAAAAAAA', creatorId: ASKER })
    const r = await ask(1, { origin: 'routine', chatId: 'c_rt_always', routine: { id: 'rt_permAlwaysAAAAAAAAAAAA', instructionSha: 'a'.repeat(64) } })
    if (r.outcome !== 'approved') throw new Error(`expected it to run, got ${r.outcome}`)
    const hub = fakeHub(db, () => 'ok')
    await sendAction(r.action.id, { db, nowMs: NOW, hub: hub.gateway, notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 }, timeoutMs: 1_000 })
    expect((await rowOf(db, r.action.id))?.state).toBe('sent')
  })

  it('still asks for more records at once than the threshold, and once the day is used up (failure 3)', async () => {
    await set({ always: true, perDayMax: 2 })
    expect(await ask(0, {}, orders(6))).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'bulk' } })
    expect([(await ask(1)).outcome, (await ask(2)).outcome]).toEqual(['approved', 'approved'])
    // The third joins the card a day's limit makes.
    expect(['waiting', 'collected']).toContain((await ask(3)).outcome)
  })

  it('writes its line with the change, and is no entry in Auto-approvals (failures 6 and 7)', async () => {
    const mark = await lastLineId(db)
    await set({ always: true })
    expect((await linesSince(db, mark)).map(l => [l.action, l.actor_id])).toEqual([['ceiling.changed', ADMIN], ['permission.granted', ADMIN]])
    expect(await permissionStore({ db }).list({ memberId: ADMIN, role: 'admin' })).toEqual([])
  })
})

describe('what always asks (failure 2)', () => {
  it('six Shopify changes take it; the other six, and a post to Slack, are refused and nothing is written', async () => {
    const takes: string[] = []
    for (const { key } of ECOMMERCE_SHOPIFY.operations) {
      const { rev } = await row(key)
      const r = await store().set({ operation: key, enabled: true, ...LIMITS, always: true, ifRev: rev }, at())
      if ('ok' in r) takes.push(key)
      else expect([key, r, (await row(key)).rev]).toEqual([key, { refused: 'always_asks' }, rev])
    }
    expect(takes.sort()).toEqual([
      'shopify.draft_order.create', 'shopify.inventory.restock', 'shopify.order.tag_add', 'shopify.order.tag_remove',
      'shopify.product.allow_overselling', 'shopify.product.stop_overselling',
    ])
    expect(await store().set({ operation: 'slack.channel.post', enabled: true, ...LIMITS, always: true, ifRev: null }, at())).toEqual({ refused: 'always_asks' })
  })

  it('a grant forged for a stock reduction never runs one', async () => {
    const OP = 'shopify.inventory.reduce'
    await ceiling(db, OP, { enabled: true, perDayMax: 50, unitsMax: 10, loweredRev: 1 })
    await insertGrant(db, {
      id: 'pg_forgedAAAAAAAAAAAAAAAA', holder: 'brand', accountId: 'shopify:store', accountGen: SHOP_GEN, operation: OP, scopeKey: ANY_SCOPE,
      perDay: 50, unitsMax: 10, policyRev: POLICY_REV, grantedRole: 'admin', ceilingRev: 1, revokedAtMs: null,
    })
    const r = await outbox(db, () => NOW).request(requestCtx({ nowMs: NOW, asker: { memberId: ADMIN, role: 'admin' } }), {
      operation: OP, args: { inventoryItemId: 'gid://shopify/InventoryItem/1', locationId: 'gid://shopify/Location/1', quantity: 1, reason: 'damaged' },
    }, { mode: 'tool' })
    expect(r).toMatchObject({ outcome: 'waiting', action: { verdict: 'exact', guardrail: 'destructive' } })
  })
})

describe('what ends it, and what leaves it (failures 4 to 6)', () => {
  beforeEach(async () => { await set({ always: true }) })

  it("Ask first ends it and leaves a person's own auto-approval, which still runs", async () => {
    await tagGrant(db)
    expect(await set({ always: false })).toMatchObject({ ok: { always: false, enabled: true } })
    expect((await ask(1)).outcome).toBe('approved')
    expect((await ask(2, {}, tagArgs(2, 'rush'))).outcome).toBe('waiting')
  })

  it("a person's own smaller auto-approval never makes them ask sooner than the rest of the team", async () => {
    await tagGrant(db, { perDay: 1 })
    expect([(await ask(1)).outcome, (await ask(2)).outcome]).toEqual(['approved', 'approved'])
  })

  it('new limits, lower or higher, leave it on and hold at once', async () => {
    expect(await set({ perDayMax: 1 })).toMatchObject({ ok: { always: true, perDayMax: 1 } })
    expect((await ask(1)).outcome).toBe('approved')
    expect((await ask(2)).outcome).not.toBe('approved')
    expect(await set({ perDayMax: 60 })).toMatchObject({ ok: { always: true } })
    expect((await ask(3)).outcome).toBe('approved')
  })

  it('Block ends it, and switching back on asks first', async () => {
    expect(await set({ enabled: false })).toMatchObject({ ok: { always: false, enabled: false } })
    expect(await ask(1)).toMatchObject({ outcome: 'refused', reason: 'over_ceiling' })
    expect(await set()).toMatchObject({ ok: { always: false, enabled: true } })
    expect((await ask(2)).outcome).toBe('waiting')
  })

  it('a store connected anew asks first again, and none connected refuses it', async () => {
    const accounts = connectorAccountStore({ db })
    await accounts.connectEnded('shopify:store', 'shopify', 'ok', 'connected', { ...at(), nowMs: NOW + 1 })
    expect((await row()).always).toBe(false)
    expect((await ask(1)).outcome).toBe('waiting')
    await accounts.recordDisconnect('shopify:store', 'shopify', { action: 'tools.disconnect', accountId: 'shopify:store', revoked: false }, { ...at(), nowMs: NOW + 2 })
    const { rev } = await row()
    expect(await set({ always: true })).toEqual({ refused: 'not_connected' })
    expect((await row()).rev).toBe(rev)
  })

  it('a stale change, or one by an Admin who no longer is one, leaves it on and writes no line', async () => {
    const mark = await lastLineId(db)
    expect(await store().set({ operation: TAG, enabled: true, ...LIMITS, always: false, ifRev: 1 }, at())).toMatchObject({ conflict: { always: true } })
    await person(db, 'm_ob_was_admin', 'member')
    expect(await set({ always: false }, 'm_ob_was_admin')).toEqual({ notWriter: true })
    expect((await row()).always).toBe(true)
    expect(await linesSince(db, mark)).toEqual([])
  })
})

describe('the route (failure 8)', () => {
  const put = async (body: unknown, connect?: unknown) => {
    const { c } = ctx(openStores(env), personPrincipal(ADMIN, 'admin'), { method: 'PUT', path: `/api/ceiling/${TAG}`, body, params: { operation: TAG }, nowMs: NOW })
    const r = await putCeiling({ ...c, env: connect ? { HUB_CONNECT: connect } : {} } as unknown as Parameters<typeof putCeiling>[0])
    return { status: r.status, body: await r.json() as Record<string, unknown> }
  }

  it("takes the store's connection from the hub when nothing has read it yet", async () => {
    await db.prepare('DELETE FROM connector_accounts').run()
    const body = { enabled: true, ...LIMITS, always: true, ifRev: 1 }
    expect(await put(body)).toEqual({ status: 409, body: { error: { code: 'conflict', reason: 'not_connected' } } })
    const connect = { listAccounts: async () => ({ ok: true, value: [{ accountId: 'shopify:store', connector: 'shopify', status: { state: 'active', paused: false, connectedAt: { ms: 5_000 } }, shop: 'store-a', currency: 'USD' }] }) }
    expect(await put(body, connect)).toMatchObject({ status: 200, body: { always: true } })
  })

  it('refuses it for one that is off', async () => {
    expect((await put({ enabled: false, ...LIMITS, always: true, ifRev: 1 })).status).toBe(400)
  })
})
