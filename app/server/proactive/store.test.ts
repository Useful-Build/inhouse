// Proactive mode's switch, budget, quiet hours and brief time (Stage 1 M5-S; N54, N55, Q12), at the store routes 180 and
// 181 call. Ways it can fail, written down first:
//  1. on in a product-shaped build, without an Admin-set budget, or with the brief in quiet hours; a budget under $10 or
//     over the maximum taken;
//  2. the Inhouse team raising the budget, setting the first one, or changing anything but "off" without an Admin-set
//     budget; an Inhouse lowering taking the Admin's name off the budget;
//  3. an off that leaves an unclaimed background row answerable or claimable, keeps an approved row's use, touches a
//     chat's row, a row in flight or a final one, or writes no lines;
//  4. a failure between writes: the off's batch partly applied (the switch without its withdrawal or its lines), or a
//     failure after BrandAgent's generation moved leaving the switch half off; a stale `ifRev` writing anything;
//  5. after a restore (the gate's epoch past BrandAgent's), an on reusing an epoch;
//  6. a corrupt row read as anything.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { ProactiveUpdateSchema } from '../../shared/contract/proactive.ts'
import { holdProactive } from '../../ops/backup/reconcile/proactive.ts'
import { brokenAudit, lastLineId, linesSince } from '../db/test-support.ts'
import type { Stmt } from '../db/sql.ts'
import { POLICY_REV } from '../permissions/policy.ts'
import { insertGrant, person } from '../permissions/test-support.ts'
import { ASKER, SHOP_GEN, fresh, outbox, requestCtx, rowOf, tagArgs, unreleasedUses, world } from '../outbox/test-support.ts'
import { proactiveOn, readGateRow } from './gate.ts'
import { proactiveStore } from './store.ts'
import type { ProactiveActor, ProactiveGen } from './store.ts'

const db = env.DB
const USD = 1_000_000
const T0 = Date.parse('2026-06-01T16:00:00Z') // 12:00 in New York, the default zone: outside every quiet window below
const ON_ENV = { INHOUSE_TEST_BUILD: '1' }
const ADMIN: ProactiveActor = { kind: 'admin', memberId: 'm_px_admin' }
const ADMIN2: ProactiveActor = { kind: 'admin', memberId: 'm_px_admin2' }
const INHOUSE: ProactiveActor = { kind: 'inhouse', memberId: 'm_px_inhouse' }

let gen = 0
let raised: number[] = []
const agent: ProactiveGen = { raise: async atLeast => { raised.push(atLeast); return (gen = Math.max(gen + 1, atLeast)) } }
let n = 0
const at = (who: ProactiveActor, nowMs = T0) => ({ actorId: who.memberId, requestId: `req-px-${++n}`, nowMs })
const store = (o: { testBuild?: boolean; hook?: (s: Stmt) => Stmt } = {}) =>
  proactiveStore({ db, env: ON_ENV, build: { testBuild: o.testBuild ?? true }, hook: o.hook })
const rev = async () => { const r = await readGateRow(db); return r.kind === 'row' ? r.gate.rev : 0 }
const put = async (who: ProactiveActor, change: Record<string, unknown>, s = store()) =>
  s.update(ProactiveUpdateSchema.parse({ ifRev: await rev(), ...change }), who, at(who), agent)
const gateRow = () => db.prepare('SELECT * FROM proactive_gate WHERE id = 1').first<Record<string, unknown>>()
const isOn = () => proactiveOn({ db, env: ON_ENV, paused: false, build: { testBuild: true } })
const activity = async (afterN: number) =>
  (await db.prepare("SELECT template, fields_json, actor_id FROM activity_lines WHERE source = 'proactive' AND n > ? ORDER BY n").bind(afterN).all<{ template: string; fields_json: string; actor_id: string }>()).results
const lastActivity = async () => (await db.prepare('SELECT COALESCE(MAX(n), 0) AS n FROM activity_lines').first<number>('n'))!

beforeEach(async () => {
  await world(db)
  await db.prepare('DELETE FROM proactive_gate').run()
  for (const a of [ADMIN, ADMIN2]) await person(db, a.memberId, 'admin')
  await db.prepare("INSERT INTO members (id, kind, status, created_at_ms) VALUES (?, 'inhouse', 'active', 1) ON CONFLICT (id) DO NOTHING").bind(INHOUSE.memberId).run()
  gen = 0
  raised = []
})

describe('turning it on (failure 1)', () => {
  it('a product-shaped build refuses `proactive_off_build` and writes nothing; the test build turns it on', async () => {
    expect(await put(ADMIN, { budgetMicro: 100 * USD })).toMatchObject({ ok: { budgetMicro: 100 * USD, enabled: false, available: true } })
    const before = { row: await gateRow(), line: await lastLineId(db) }
    expect(await put(ADMIN, { enabled: true }, store({ testBuild: false }))).toEqual({ refused: 'proactive_off_build' })
    expect(await gateRow()).toEqual(before.row)
    expect(await linesSince(db, before.line)).toEqual([])
    expect(raised).toEqual([])
    // The same build still saves a budget and quiet hours, and turns it off: only "on" is refused.
    expect((await store({ testBuild: false }).state(T0)).available).toBe(false)
    expect(await put(ADMIN, { quietFrom: '21:00' }, store({ testBuild: false }))).toMatchObject({ ok: { quietFrom: '21:00' } })
    expect(await put(ADMIN, { enabled: true })).toMatchObject({ ok: { enabled: true, epoch: 1, adminBudgetSet: true } })
    expect(await isOn()).toBe(true)
  })

  it('needs a budget an Admin set: refused `budget_required` with none, writing nothing', async () => {
    expect(await put(ADMIN, { enabled: true })).toEqual({ invalid: 'budget_required' })
    expect(await gateRow()).toBeNull()
    // In one change with the budget, it's on.
    expect(await put(ADMIN, { enabled: true, budgetMicro: 10 * USD })).toMatchObject({ ok: { enabled: true, budgetMicro: 10 * USD, budgetSetBy: ADMIN.memberId } })
  })

  it('a budget under $10 or over $1,000 never reaches the store (the body\'s schema)', () => {
    for (const budgetMicro of [0, 9_999_999, 1000 * USD + 1, 10.5 * USD + 0.5]) {
      expect(ProactiveUpdateSchema.safeParse({ ifRev: 0, enabled: true, budgetMicro }).success, String(budgetMicro)).toBe(false)
    }
    for (const budgetMicro of [10 * USD, 1000 * USD]) expect(ProactiveUpdateSchema.safeParse({ ifRev: 0, budgetMicro }).success).toBe(true)
  })

  it('refuses `brief_in_quiet` when the brief time falls in quiet hours, on or while turning on', async () => {
    await put(ADMIN, { budgetMicro: 100 * USD })
    expect(await put(ADMIN, { enabled: true, briefAt: '06:30' })).toEqual({ invalid: 'brief_in_quiet' })
    expect(await put(ADMIN, { enabled: true, briefAt: '07:00' })).toMatchObject({ ok: { enabled: true, briefAt: '07:00' } })
    // While on: quiet hours moved over the brief are refused too; with the brief moved in the same change they're taken.
    expect(await put(ADMIN, { quietTo: '08:00' })).toEqual({ invalid: 'brief_in_quiet' })
    expect(await put(ADMIN, { quietTo: '08:00', briefAt: '08:15' })).toMatchObject({ ok: { quietTo: '08:00', briefAt: '08:15' } })
    // A wrapped window that ends at the brief is fine (the end isn't quiet); equal values are none.
    expect(await put(ADMIN, { quietFrom: '08:15', quietTo: '08:15' })).toMatchObject({ ok: { quietFrom: '08:15', quietTo: '08:15' } })
  })
})

describe('Q12: the Inhouse team within an Admin-set budget (failure 2)', () => {
  it('without an Admin-set budget the Inhouse team changes nothing but "off"', async () => {
    const line = await lastLineId(db)
    expect(await put(INHOUSE, { budgetMicro: 50 * USD })).toEqual({ refused: 'forbidden' })
    expect(await put(INHOUSE, { enabled: true, budgetMicro: 50 * USD })).toEqual({ refused: 'forbidden' })
    expect(await put(INHOUSE, { quietFrom: '22:00' })).toEqual({ refused: 'forbidden' })
    expect(await put(INHOUSE, { enabled: true })).toEqual({ refused: 'forbidden' })
    // "Off" when it's already off changes nothing and is answered.
    expect(await put(INHOUSE, { enabled: false })).toMatchObject({ ok: { enabled: false, rev: 0 } })
    expect(await gateRow()).toBeNull()
    expect(await linesSince(db, line)).toEqual([])
  })

  it('with one, it switches on and off, lowers the budget (the Admin keeps their name on it) and edits quiet hours, but never raises it', async () => {
    await put(ADMIN, { budgetMicro: 100 * USD })
    expect(await put(INHOUSE, { enabled: true })).toMatchObject({ ok: { enabled: true, budgetSetBy: ADMIN.memberId } })
    expect(await put(INHOUSE, { budgetMicro: 40 * USD })).toMatchObject({ ok: { budgetMicro: 40 * USD, budgetSetBy: ADMIN.memberId, adminBudgetSet: true } })
    const before = { row: await gateRow(), line: await lastLineId(db) }
    expect(await put(INHOUSE, { budgetMicro: 40 * USD + 1 })).toEqual({ refused: 'forbidden' })
    expect(await put(INHOUSE, { budgetMicro: 1000 * USD, quietFrom: '21:00' })).toEqual({ refused: 'forbidden' })
    expect(await gateRow()).toEqual(before.row)
    expect(await linesSince(db, before.line)).toEqual([])
    expect(await put(INHOUSE, { quietFrom: '21:00', quietTo: '06:00' })).toMatchObject({ ok: { quietFrom: '21:00', quietTo: '06:00' } })
    expect(await put(INHOUSE, { enabled: false })).toMatchObject({ ok: { enabled: false } })
    // An Admin raises it, and their name goes on it.
    expect(await put(ADMIN2, { budgetMicro: 200 * USD })).toMatchObject({ ok: { budgetMicro: 200 * USD, budgetSetBy: ADMIN2.memberId } })
  })

  it('every change is audited with its actor: the switch with its epoch, settings with what changed', async () => {
    const line = await lastLineId(db)
    const act = await lastActivity()
    await put(ADMIN, { budgetMicro: 100 * USD, quietFrom: '21:00' })
    await put(INHOUSE, { enabled: true })
    await put(INHOUSE, { budgetMicro: 60 * USD, briefAt: '08:00' })
    await put(INHOUSE, { enabled: false })
    expect((await linesSince(db, line)).map(l => [l.actor_id, l.action, JSON.parse(l.args_json)])).toEqual([
      [ADMIN.memberId, 'proactive.settings_changed', { changed: ['budget', 'quiet_hours'], budgetMicro: 100 * USD }],
      [INHOUSE.memberId, 'proactive.switched', { enabled: true, epoch: 1 }],
      [INHOUSE.memberId, 'proactive.settings_changed', { changed: ['budget', 'brief_at'], budgetMicro: 60 * USD }],
      [INHOUSE.memberId, 'proactive.switched', { enabled: false, epoch: 2 }],
    ])
    expect((await activity(act)).map(a => [a.template, JSON.parse(a.fields_json), a.actor_id])).toEqual([
      ['proactive_switched', { state: 'on' }, INHOUSE.memberId],
      ['proactive_switched', { state: 'off' }, INHOUSE.memberId],
    ])
  })
})

/** Background rows: two unclaimed (a waiting card, an approved one with its use), and controls. */
async function backgroundWorld(epoch: number) {
  const ask = async (order: number) => {
    const r = await outbox(db, () => T0).request(requestCtx({ nowMs: T0 }), { operation: 'shopify.order.tag_add', args: tagArgs(order) }, { mode: 'tool' })
    if (r.outcome === 'refused') throw new Error(r.reason)
    return r.action.id
  }
  const waiting = await ask(1)
  const chatWaiting = await ask(2)
  await insertGrant(db, {
    id: `pg_${fresh('g').replace(/[^A-Za-z0-9]/g, '').padEnd(22, 'A').slice(0, 22)}`, holder: `member:${ASKER}`, accountId: 'shopify:store',
    accountGen: SHOP_GEN, operation: 'shopify.order.tag_add', scopeKey: 'shop=store-a', perDay: 50, unitsMax: 1, policyRev: POLICY_REV,
    grantedRole: 'member', ceilingRev: 1, revokedAtMs: null,
  })
  const approved = await ask(3)
  const chatApproved = await ask(4)
  const sending = await ask(5)
  const sent = await ask(6)
  await db.prepare("UPDATE outbox_actions SET state = 'sending' WHERE id = ?").bind(sending).run()
  await db.prepare("UPDATE outbox_actions SET state = 'sent' WHERE id = ?").bind(sent).run()
  for (const id of [waiting, approved, sending, sent]) await db.prepare('UPDATE outbox_actions SET proactive_epoch = ? WHERE id = ?').bind(epoch, id).run()
  expect((await rowOf(db, approved))!.state).toBe('approved')
  expect(await unreleasedUses(db, approved)).toHaveLength(1)
  return { waiting, approved, chatWaiting, chatApproved, sending, sent }
}

describe('turning it off (failure 3)', () => {
  it('withdraws every unclaimed background row in the off\'s batch, releases the approved one\'s use, one id-only line each; a chat\'s rows, a row in flight and a final one untouched', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    const rows = await backgroundWorld(1)
    const before = { chatWaiting: await rowOf(db, rows.chatWaiting), chatApproved: await rowOf(db, rows.chatApproved), sending: await rowOf(db, rows.sending), sent: await rowOf(db, rows.sent) }
    const line = await lastLineId(db)
    const act = await lastActivity()

    expect(await put(INHOUSE, { enabled: false })).toMatchObject({ ok: { enabled: false, epoch: 2 } })

    for (const id of [rows.waiting, rows.approved]) expect(await rowOf(db, id), id).toMatchObject({ state: 'withdrawn', lapsed_reason: 'proactive_off', final_at_ms: T0 })
    expect(await unreleasedUses(db, rows.approved)).toEqual([])
    expect(await rowOf(db, rows.chatWaiting)).toEqual(before.chatWaiting)
    expect(await rowOf(db, rows.chatApproved)).toEqual(before.chatApproved)
    expect(await unreleasedUses(db, rows.chatApproved)).toHaveLength(1)
    expect(await rowOf(db, rows.sending)).toEqual(before.sending)
    expect(await rowOf(db, rows.sent)).toEqual(before.sent)
    const lines = (await linesSince(db, line)).map(l => [l.actor_id, l.action, l.target_id, JSON.parse(l.args_json)])
    expect(lines).toEqual(expect.arrayContaining([
      [INHOUSE.memberId, 'action.lapsed', rows.waiting, { actionId: rows.waiting, reason: 'proactive_off', released: false }],
      [INHOUSE.memberId, 'action.lapsed', rows.approved, { actionId: rows.approved, reason: 'proactive_off', released: true }],
      [INHOUSE.memberId, 'proactive.switched', null, { enabled: false, epoch: 2 }],
    ]))
    expect(lines).toHaveLength(3)
    expect((await activity(act)).map(a => a.template)).toEqual(['proactive_switched'])
    // A card answer after the off finds nothing to approve: the row is final.
    const answer = await outbox(db, () => T0 + 1).answer({ memberId: ASKER, role: 'member' }, rows.waiting, { choice: 'once', ifRev: (await rowOf(db, rows.waiting))!.rev })
    expect(answer).toHaveProperty('refused')
    expect((await rowOf(db, rows.waiting))!.state).toBe('withdrawn')
  })

  it('a failure in the off\'s batch applies none of it: still on, rows unclaimed, the use held, no line', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    const rows = await backgroundWorld(1)
    const before = { gate: await gateRow(), waiting: await rowOf(db, rows.waiting), approved: await rowOf(db, rows.approved), line: await lastLineId(db), act: await lastActivity() }
    await expect(put(ADMIN, { enabled: false }, store({ hook: brokenAudit }))).rejects.toThrow()
    expect(await gateRow()).toEqual(before.gate)
    expect(await rowOf(db, rows.waiting)).toEqual(before.waiting)
    expect(await rowOf(db, rows.approved)).toEqual(before.approved)
    expect(await unreleasedUses(db, rows.approved)).toHaveLength(1)
    expect(await linesSince(db, before.line)).toEqual([])
    expect(await activity(before.act)).toEqual([])
    // BrandAgent's generation moved before the batch failed: it's ahead of the gate's epoch, so its final permit refuses
    // the row's epoch (the safe side) until the retry, which takes the epoch past it.
    expect(gen).toBe(2)
    expect((await readGateRow(db) as { gate: { epoch: number } }).gate.epoch).toBe(1)
    expect(await put(ADMIN, { enabled: false })).toMatchObject({ ok: { enabled: false, epoch: 3 } })
    expect(gen).toBe(3)
    for (const id of [rows.waiting, rows.approved]) expect((await rowOf(db, id))!.state).toBe('withdrawn')
  })

  it('a write that lands between the read and the batch wins: 409 with the state as it is, nothing else written', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    const rows = await backgroundWorld(1)
    const ifRev = await rev()
    // BrandAgent's call is where another request's write gets in (an Admin's quiet-hours edit).
    const racing: ProactiveGen = { raise: async atLeast => {
      await db.prepare("UPDATE proactive_gate SET quiet_from = '21:00', rev = rev + 1 WHERE id = 1").run()
      return agent.raise(atLeast)
    } }
    const line = await lastLineId(db)
    const done = await store().update({ ifRev, enabled: false }, ADMIN, at(ADMIN), racing)
    expect(done).toMatchObject({ conflict: { enabled: true, quietFrom: '21:00', rev: ifRev + 1 } })
    expect(await isOn()).toBe(true)
    expect((await rowOf(db, rows.waiting))!.state).toBe('waiting')
    expect(await linesSince(db, line)).toEqual([])
  })

  it('a stale ifRev is 409 before BrandAgent is asked, and writes nothing', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    raised = []
    const done = await store().update({ ifRev: 0, enabled: false }, ADMIN, at(ADMIN), agent)
    expect(done).toMatchObject({ conflict: { enabled: true, rev: 1 } })
    expect(raised).toEqual([])
  })
})

describe('epochs after a restore (failure 5, #830\'s note)', () => {
  it('a restore puts the gate past BrandAgent; the next on takes max(generation, epoch) + 1, so a restored row\'s epoch never matches', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    expect(gen).toBe(1)
    // The backup held a background row at epoch 1 and the gate on; the reconcile turns it off and raises its epoch.
    await holdProactive(db, { restoreId: '20261130T000000000Z-0000abcd', nowMs: T0, actorId: ADMIN.memberId })
    expect(await gateRow()).toMatchObject({ enabled: 0, epoch: 2 })
    expect(await isOn()).toBe(false)
    expect(await put(INHOUSE, { enabled: true })).toMatchObject({ ok: { enabled: true, epoch: 3 } })
    expect(raised[raised.length - 1]).toBe(3)
    expect(gen).toBe(3)
    // BrandAgent ahead of the row (its generation kept, a database restored from long ago): the on passes it too.
    gen = 9
    await put(ADMIN, { enabled: false })
    expect(await gateRow()).toMatchObject({ epoch: 10 })
    await db.prepare('UPDATE proactive_gate SET epoch = 4 WHERE id = 1').run()
    expect(await put(ADMIN, { enabled: true })).toMatchObject({ ok: { epoch: 11 } })
  })
})

describe('a corrupt row (failure 6)', () => {
  it('is off for every start, and the routes fail loud instead of showing it', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 100 * USD })
    expect(await isOn()).toBe(true)
    await db.prepare('UPDATE proactive_gate SET budget_micro = 5 WHERE id = 1').run()
    expect(await isOn()).toBe(false)
    await expect(store().state(T0)).rejects.toThrow(/doesn't parse/)
    await expect(put(ADMIN, { enabled: false })).rejects.toThrow(/doesn't parse/)
  })

  it('a missing row is off, and route 180 shows the defaults', async () => {
    expect(await isOn()).toBe(false)
    expect(await store().state(T0)).toEqual({
      available: true, enabled: false, budgetMicro: null, budgetSetBy: null, adminBudgetSet: false, quietFrom: '20:00', quietTo: '07:00', briefAt: '07:30',
      epoch: 0, rev: 0, updatedBy: null, updatedAt: null, pool: { capMicro: 0, spentMicro: 0, todayMicro: 0, dayShareMicro: 0, state: 'off' },
    })
  })
})

describe('route 180\'s pool', () => {
  it('reads the pool\'s month row and today\'s row in the brand\'s zone, and its state by the gate\'s rules', async () => {
    await put(ADMIN, { enabled: true, budgetMicro: 30 * USD })
    // June has 30 days: a $1 share. 12:00 in New York on June 1.
    await db.prepare("INSERT INTO usage_months (month, cap_micro, reserved_micro, spent_micro) VALUES ('2026-06:proactive', 0, 250000, 1000000) ON CONFLICT (month) DO UPDATE SET reserved_micro = 250000, spent_micro = 1000000").run()
    await db.prepare("INSERT INTO usage_pool_days (day, reserved_micro, spent_micro) VALUES ('2026-06-01', 250000, 600000) ON CONFLICT (day) DO UPDATE SET reserved_micro = 250000, spent_micro = 600000").run()
    expect((await store().state(T0)).pool).toEqual({ capMicro: 30 * USD, spentMicro: 1_250_000, todayMicro: 850_000, dayShareMicro: 1_000_000, state: 'urgent_only' })
    // The same pool off: cap 0, state off.
    await put(ADMIN, { enabled: false })
    expect((await store().state(T0)).pool).toMatchObject({ capMicro: 0, state: 'off' })
    await db.prepare("DELETE FROM usage_pool_days WHERE day = '2026-06-01'").run()
    await db.prepare("DELETE FROM usage_months WHERE month = '2026-06:proactive'").run()
  })
})
