// A whole fix on one card, before anything goes out: how its steps are stored, who answers and what a yes covers, on the
// real D1. Ways it can fail, written first:
//  1. storing: some of the steps are stored and not others; a step's arguments, hash or batch isn't the one its own call
//     would have made; a replay or the same steps again make a second card; the widest card there can be isn't stored at all;
//  2. a list that isn't one card is taken: outside a fix, one step or eleven, two alike, one already waiting, one that may
//     have gone out already, one that spends or uses an earlier step's result; or an ordinary value reads as that;
//  3. grouping gets round a limit that counts cards: the five of a kind waiting, the batch's size, the units of one call;
//  4. an answer covers something the person wasn't shown: a stale revision, another count of steps, a step changed or
//     withdrawn since, a choice the card never offered; or a client that doesn't know steps approves them;
//  5. the wrong person answers: an admins step on a member's card, a rule changed for one step while the card waits;
//  6. "Change something" gives the agent its note more than once, or on part of the group;
//  7. a step is answered, taken back or undone on its own.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { openStores } from '../../db/stores.ts'
import { answerAction } from '../../api/actions.ts'
import { ctx, lastLineId, linesSince, personPrincipal } from '../../db/test-support.ts'
import { MEMBERS_APPROVE_KEY } from '../../permissions/members-approve.ts'
import { ceiling } from '../../permissions/test-support.ts'
import type { Proposed } from '../../permissions/types.ts'
import { ADMINS_APPROVER, cardsOf } from '../card.ts'
import type { Viewer } from '../card.ts'
import { WAITING_SINGLES_MAX } from '../batch/request.ts'
import { itemsOf } from '../batch/test-support.ts'
import { factsView } from '../detail.ts'
import { outboxFacts } from '../facts.ts'
import { openOutbox, outboxStore } from '../store.ts'
import { ADMIN, ASKER, fresh, HUB_FACTS, OTHER, requestCtx, rowOf } from '../test-support.ts'
import { LAPSE_TEXT, LIMIT_RAISED_TEXT, STEP_OFF_TEXT } from '../words.ts'
import { STEPS, usesEarlierStep } from './request.ts'
import { aroundBatch, askSteps, cardWith, drain, FIX, fixWorld, hold, ME, NOTES, note, port, rowsOf, statesOf, stepHub, tag } from './test-support.ts'

declare global {
  var __INHOUSE_HUB_TEST__: boolean
}
globalThis.__INHOUSE_HUB_TEST__ = false

const db = env.DB
const T0 = 1_800_000_000_000
let now = T0
const clock = () => now
const AN_ADMIN = { memberId: ADMIN, role: 'admin' as const }
const rows = async () => (await db.prepare('SELECT COUNT(*) AS n FROM outbox_actions').first<{ n: number }>())!.n
const items = async () => (await db.prepare('SELECT COUNT(*) AS n FROM outbox_items').first<{ n: number }>())!.n
const range = (n: number, from = 1) => Array.from({ length: n }, (_, i) => from + i)
const two = () => [tag([1]), tag([2])]

beforeEach(async () => {
  now = T0
  await fixWorld(db)
})

describe('storing the steps (failure 1)', () => {
  it('a step the store would refuse as it is stores nothing, and the agent is told which and why', async () => {
    await ceiling(db, 'shopify.refund.create', { enabled: true, perDayMax: 50_000, loweredRev: 1, unitsMax: 50_000 })
    await db.prepare("UPDATE connector_accounts SET currency = 'USD' WHERE account_id = 'shopify:store'").run()
    const refund: Proposed = { operation: 'shopify.refund.create', args: { orderId: 'gid://shopify/Order/9001', lines: [], shippingMinor: 500, amount: { minor: 500, currency: 'USD' }, restock: false, notifyCustomer: false } }
    const outbox = openOutbox({ db, now: clock, requestId: fresh('req'), facts: outboxFacts({
      db, hubAccounts: async () => HUB_FACTS,
      cardFacts: async () => factsView({ orders: null, variants: null, refund: { problem: 'amount_changed', suggestedMinor: 320, lines: [], payments: [] } }),
    }), schedule: async () => {} })
    const r = await outbox.requestSteps(requestCtx({ nowMs: now, chatId: FIX }), [tag([1]), refund])
    expect(r).toMatchObject({ outcome: 'refused', reason: 'invalid_args', step: 2, text: expect.stringContaining('$3.20') })
    expect(await rows()).toBe(0)
  })

  it('two steps that refund the same line, or the same shipping, store nothing: each was checked as if it were the only one', async () => {
    await ceiling(db, 'shopify.refund.create', { enabled: true, perDayMax: 50_000, loweredRev: 1, unitsMax: 50_000 })
    await db.prepare("UPDATE connector_accounts SET currency = 'USD' WHERE account_id = 'shopify:store'").run()
    const refund = (line: number, quantity: number, shippingMinor = 0): Proposed => ({ operation: 'shopify.refund.create', args: {
      orderId: 'gid://shopify/Order/9001', lines: [{ lineItemId: `gid://shopify/LineItem/${line}`, quantity }], shippingMinor, amount: { minor: 500, currency: 'USD' }, restock: false, notifyCustomer: false } })
    const ask = (steps: Proposed[]) => port(db, clock).requestSteps(requestCtx({ nowMs: now, chatId: FIX }), steps)
    for (const steps of [[refund(1, 1), refund(1, 2)], [refund(1, 1, 500), refund(2, 1, 500)]]) {
      expect(await ask(steps)).toMatchObject({ outcome: 'refused', reason: 'invalid_args', step: 2 })
    }
    expect(await rows()).toBe(0)
    expect(await ask([refund(1, 1, 500), refund(2, 1)])).toMatchObject({ outcome: 'waiting' })
  })

  it('a card takes one order cancel at most: a second, for any order, stores nothing; one beside another kind of step is a card', async () => {
    await ceiling(db, 'shopify.order.cancel', { enabled: true, perDayMax: 50, loweredRev: 1 })
    const cancel = (order: number, more: Record<string, unknown> = {}): Proposed => ({ operation: 'shopify.order.cancel', args: { orderId: `gid://shopify/Order/${order}`, reason: 'customer', restock: true, ...more } })
    const ask = (steps: Proposed[]) => port(db, clock).requestSteps(requestCtx({ nowMs: now, chatId: FIX }), steps)
    for (const steps of [[cancel(9001), cancel(9002)], [tag([1]), cancel(9001), cancel(9001, { restock: false })], [cancel(9001), tag([1]), cancel(9003, { reason: 'fraud' })]]) {
      const r = await ask(steps)
      expect(r).toMatchObject({ outcome: 'refused', reason: 'invalid_args', step: steps.length })
      if (r.outcome === 'refused') expect(r.text).toContain('A card cancels one order at most, and an earlier step already cancels one, so nothing was asked or sent.')
    }
    expect(await rows()).toBe(0)
    const one = await ask([tag([1]), cancel(9001)])
    expect(one).toMatchObject({ outcome: 'waiting' })
    expect(await rows()).toBe(2)
  })

  it('each step is the row its own call would have made, in order, a step of many records a batch', async () => {
    const proposed = [tag([1]), tag(range(5, 10)), tag([2], 'late')]
    const card = await cardWith(db, clock, proposed)
    const steps = await rowsOf(db, card.id)
    expect(steps.map(s => [s.group_step, s.group_id, s.kind, s.state, s.verdict, s.records, s.items_n])).toEqual([
      [1, card.id, 'single', 'waiting', 'exact', 1, 0], [2, card.id, 'batch', 'waiting', 'exact', 5, 5], [3, card.id, 'single', 'waiting', 'exact', 1, 0],
    ])
    expect((await itemsOf(db, steps[1]!.id)).map(i => i.n)).toEqual([1, 2, 3, 4, 5])
    // The same calls one at a time, in another fix's task.
    await db.prepare("INSERT INTO today_fixes (id, kind, item_id, chat_id, started_by, started_at_ms) VALUES ('fx_h', 'stock', 'p_2', 'c_alone', ?, 1)").bind(ASKER).run()
    for (const [i, p] of proposed.entries()) {
      const alone = await port(db, clock).request(requestCtx({ nowMs: now, chatId: 'c_alone' }), p, { mode: 'tool' })
      if (alone.outcome !== 'waiting') throw new Error(alone.outcome)
      const step = steps[i]!
      for (const k of ['args_json', 'payload_hash', 'scope_key', 'scope_json', 'account_id', 'account_gen', 'operation', 'units', 'records', 'detail_json', 'approver', 'approver_kind', 'expires_at_ms'] as const) expect(step[k], k).toEqual(alone.action[k])
      // Its words too, but for "Always allow", which a fix never offers.
      const { always: _a, askMode: _m, ...words } = JSON.parse(alone.action.card_json) as Record<string, unknown>
      expect(JSON.parse(step.card_json)).toEqual(words)
    }
  })

  it('a step the insert refuses undoes them all, and the tool call they came from can be made again', async () => {
    // The third step's row can't go in: its place in the group is taken by a row a bug left there.
    const broken = new Proxy(db, {
      get(t, k) {
        if (k !== 'batch') { const v = Reflect.get(t, k) as unknown; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v }
        return (stmts: D1PreparedStatement[]) => t.batch(stmts.filter((_, i) => i !== 2))
      },
    })
    const ctx = { invocation: { runId: 'r', turnId: 't', toolUseId: fresh('tu') } }
    await expect(askSteps(broken, clock, [tag([1]), tag([2]), tag([3])], ctx)).rejects.toThrow()
    expect(await rows()).toBe(0)
    expect((await askSteps(db, clock, [tag([1]), tag([2]), tag([3])], ctx)).outcome).toBe('waiting')
  })

  it('a replay and the same steps again answer with the one card; other steps under a used call are refused', async () => {
    const ctx = { invocation: { runId: 'r', turnId: 't', toolUseId: fresh('tu') } }
    const card = await cardWith(db, clock, two(), ctx)
    expect(await askSteps(db, clock, two(), ctx)).toMatchObject({ outcome: 'existing', action: { id: card.id } })
    expect(await askSteps(db, clock, two())).toMatchObject({ outcome: 'waiting', existing: true, action: { id: card.id } })
    expect(await askSteps(db, clock, [tag([1]), tag([3])], ctx)).toMatchObject({ outcome: 'refused', reason: 'invocation_conflict' })
    expect(await rows()).toBe(2)
    const [a, b] = await Promise.all([askSteps(db, clock, [tag([7]), tag([8])]), askSteps(db, clock, [tag([7]), tag([8])])])
    expect([a.outcome, b.outcome]).toEqual(['waiting', 'waiting'])
    expect(await rows()).toBe(4)
  })

  it('one audit line a step, each naming its own action', async () => {
    const from = await lastLineId(db)
    const card = await cardWith(db, clock, two())
    const lines = await linesSince(db, from)
    expect(lines.map(l => [l.action, l.target_id])).toEqual((await rowsOf(db, card.id)).map(r => ['action.requested', r.id]))
  })

  it('a card marks one order shipped at most, and processes a return once: a second stores nothing; either beside another kind of step is a card', async () => {
    await ceiling(db, 'shopify.fulfillment.create', { enabled: true, perDayMax: 50, loweredRev: 1 })
    await ceiling(db, 'shopify.return.process', { enabled: true, perDayMax: 1000, loweredRev: 1, unitsMax: 500 })
    const ship = (order: number, more: Record<string, unknown> = {}): Proposed => ({ operation: 'shopify.fulfillment.create', args: { orderId: `gid://shopify/Order/${order}`, ...more } })
    const receive = (name: string, place = 601): Proposed => ({ operation: 'shopify.return.process', args: { orderId: 'gid://shopify/Order/9001', returnName: name, locationId: `gid://shopify/Location/${place}`, units: 2 } })
    const ask = (steps: Proposed[]) => port(db, clock).requestSteps(requestCtx({ nowMs: now, chatId: FIX }), steps)
    for (const steps of [[ship(9001), ship(9002)], [tag([1]), ship(9001), ship(9001, { tracking: { number: 'TRK-1' } })]]) {
      const r = await ask(steps)
      expect(r).toMatchObject({ outcome: 'refused', reason: 'invalid_args', step: steps.length })
      if (r.outcome === 'refused') expect(r.text).toContain('A card marks one order shipped at most, and an earlier step already marks one, so nothing was asked or sent.')
    }
    // The same return at another location isn't the same step, and would restock it in both places.
    const twice = await ask([receive('#9001-R1'), receive('#9001-R1', 602)])
    expect(twice).toMatchObject({ outcome: 'refused', reason: 'invalid_args', step: 2 })
    if (twice.outcome === 'refused') expect(twice.text).toContain('An earlier step already processes this return, so nothing was asked or sent.')
    expect(await rows()).toBe(0)
    // Several returns to a card is what a returns fix is for, and one shipment sits beside them.
    expect(await ask([receive('#9001-R1'), receive('#9001-R2'), ship(9001)])).toMatchObject({ outcome: 'waiting' })
    expect(await rows()).toBe(3)
  })
})

describe('what is no one card (failure 2)', () => {
  const refused = async (proposed: readonly Proposed[], reason: string, step?: number, ctx: Parameters<typeof askSteps>[3] = {}) => {
    const before = [await rows(), await items()]
    const r = await askSteps(db, clock, proposed, ctx)
    expect(r).toMatchObject({ outcome: 'refused', reason, ...(step !== undefined ? { step } : {}) })
    if (r.outcome === 'refused' && step !== undefined) expect(r.text).toContain(`Step ${step} can’t be on this card.`)
    expect([await rows(), await items()]).toEqual(before)
  }

  it('outside a fix, too few or too many, and two alike', async () => {
    await refused(two(), 'not_a_fix', undefined, { chatId: 'c_ordinary' })
    await refused([tag([1])], 'steps_count')
    await refused(range(STEPS.max + 1).map(n => tag([n], `t${n}`)), 'steps_count')
    await refused([tag([1]), tag([2]), tag([1])], 'steps_alike', 3)
  })

  it('a step that already waits, on its own card or on another fix card', async () => {
    const alone = await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([1]), { mode: 'tool' })
    expect(alone.outcome).toBe('waiting')
    await refused([tag([5]), tag([1])], 'step_waiting', 2)
    const card = await cardWith(db, clock, [tag([6]), tag([7])])
    await refused([tag([7]), tag([8])], 'step_waiting', 1)
    // One waiting as an item on a collected card is waiting too.
    expect((await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([30]), { mode: 'tool', collect: true, script: true })).outcome).toBe('collected')
    await refused([tag([31]), tag([30])], 'step_waiting', 2)
    // A call for one of its steps alone is that card, not a second one.
    expect(await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([7]), { mode: 'tool' })).toMatchObject({ outcome: 'waiting', action: { id: card.id } })
    // So is a call for one record of a bulk step.
    const bulk = await cardWith(db, clock, [tag([40]), tag(range(5, 50))])
    expect(await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([52]), { mode: 'tool' })).toMatchObject({ outcome: 'waiting', existing: true, action: { id: bulk.id } })
  })

  it('a change that may have gone out, as a step, inside a step and as a card of its own', async () => {
    const card = await cardWith(db, clock, two())
    await db.prepare("UPDATE outbox_actions SET state = CASE WHEN group_step = 1 THEN 'needs_check' ELSE 'withdrawn' END WHERE group_id = ?").bind(card.id).run()
    await refused([tag([2]), tag([1])], 'unclear', 2)
    await refused([tag([2]), tag([1, 4, 5, 6])], 'unclear', 2)
    expect(await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([1]), { mode: 'tool' })).toMatchObject({ outcome: 'refused', reason: 'unclear' })
    // The one that didn't run can be offered again, and so can the unclear one once a person said it didn't go.
    await cardWith(db, clock, [tag([2]), tag([3])])
    await db.prepare("UPDATE outbox_actions SET state = 'failed' WHERE id = ?").bind(card.id).run()
    await cardWith(db, clock, [tag([1]), tag([4])])
  })

  it('a step that uses an earlier one’s result', async () => {
    await refused([tag([1]), note('Refund {{step1.id}}')], 'needs_earlier_step', 2)
    for (const v of ['{{step1.id}}', '${steps[0].id}', '$step_1', '<id from step 1>', '[result of step 2]', '<step 1 output>', 'step1.id', { a: [{ b: '{{ steps.1.result }}' }] }]) expect(usesEarlierStep(v), JSON.stringify(v)).toBe(true)
    for (const v of [
      'Hi {{ first_name }}', '<h2 id="step-1">Step 1: unbox it</h2>', '<a href="#step1">the result</a>', 'step-1.png', 'Follow step 1, then step 2.', '[Step 1] Open the box', '$100 off', 7, null,
    ]) expect(usesEarlierStep(v), JSON.stringify(v)).toBe(false)
  })

  it('a step that is off, or over the largest call', async () => {
    await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 5, bulkThreshold: 5, batchMax: 100 })
    await refused([tag([1]), tag(range(6, 10))], 'over_limit', 2)
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 })
    await refused(two(), 'over_ceiling', 1)
  })
})

describe('the widest card (failure 1)', () => {
  const V = 'gid://shopify/ProductVariant/7'
  const [O, P] = ['gid://shopify/Order/9', 'gid://shopify/Product/8']
  const stock = { inventoryItemId: 'gid://shopify/InventoryItem/6', locationId: 'gid://shopify/Location/3', quantity: 2 }
  /** One call of each operation that can be a step, each a single action. */
  const EACH: Proposed[] = [
    tag([1]), { operation: 'shopify.order.tag_remove', args: { orderIds: [O], tags: ['late'] } },
    { operation: 'shopify.draft_order.create', args: { lines: [{ variantId: V, quantity: 1 }] } },
    { operation: 'shopify.inventory.restock', args: { ...stock, reason: 'restock' } }, { operation: 'shopify.inventory.reduce', args: { ...stock, reason: 'damaged' } },
    { operation: 'shopify.product.stop_overselling', args: { variantId: V } }, { operation: 'shopify.product.allow_overselling', args: { variantId: V } },
    { operation: 'shopify.product.pause_selling', args: { productId: P, status: 'ACTIVE' } }, { operation: 'shopify.product.resume_selling', args: { productId: P, status: 'ACTIVE' } },
    { operation: 'shopify.order.hold', args: { orderId: O, reason: 'bad_batch' } }, { operation: 'shopify.order.release_hold', args: { orderId: O } }, note('hi'),
  ]
  const many = (operation: 'shopify.order.tag_add' | 'shopify.order.tag_remove', from: number): Proposed => ({ operation, args: { orderIds: range(20, from).map(o => `gid://shopify/Order/${o}`), tags: ['late'] } })

  it.each([
    ['ten single actions', EACH.slice(0, STEPS.max), 0],
    ['two batches among them', [many('shopify.order.tag_add', 100), many('shopify.order.tag_remove', 200), ...EACH.slice(4)], 2],
  ] as const)('ten steps of ten different operations, %s: stored, shown, answered and sent', async (_what, proposed, batches) => {
    expect(new Set(proposed.map(p => p.operation)).size).toBe(STEPS.max)
    for (const p of proposed) if (p.operation !== 'mcp.tool.call') await ceiling(db, p.operation, { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 3, batchMax: 100 })
    const card = await cardWith(db, clock, proposed, { asker: AN_ADMIN })
    expect((await rowsOf(db, card.id)).map(r => r.kind).filter(k => k === 'batch')).toHaveLength(batches)
    const port1 = outboxStore({ db })
    expect((await port1.cards(AN_ADMIN, [(await port1.get(AN_ADMIN, card.id))!], now))[0]!.steps!.items).toHaveLength(STEPS.max)
    expect(await port(db, clock).answer(AN_ADMIN, card.id, { choice: 'approve', ifRev: card.rev, steps: STEPS.max })).toMatchObject({ action: { state: 'approved' } })
    await drain(db, card.id, stepHub(db, () => 'ok').gateway, clock)
    expect(await statesOf(db, card.id)).toEqual(Array(STEPS.max).fill('sent'))
  })
})

describe('limits that count cards (failure 3)', () => {
  const singles = (n: number, from: number) => range(n, from).map(o => tag([o]))
  const remove = (o: number): Proposed => ({ operation: 'shopify.order.tag_remove', args: { orderIds: [`gid://shopify/Order/${o}`], tags: ['late'] } })
  const alone = (p: Proposed) => port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), p, { mode: 'tool' })

  it('a fix of ten steps of one kind is one card waiting: it fits a fresh task and leaves room for four more', async () => {
    await cardWith(db, clock, singles(STEPS.max, 1))
    for (let i = 1; i < WAITING_SINGLES_MAX; i++) expect(await alone(tag([100 + i]))).toMatchObject({ outcome: 'waiting', existing: false })
    // Five cards wait now, for a call of its own and for a fix alike.
    expect(await alone(tag([200]))).toMatchObject({ outcome: 'collected' })
    expect(await askSteps(db, clock, singles(2, 300))).toMatchObject({ outcome: 'refused', reason: 'too_many_waiting' })
  })

  it('five fixes of a kind are the most that wait; one of the kinds a fix holds being full refuses it, and a batch step takes no room', async () => {
    await ceiling(db, 'shopify.order.tag_remove', { enabled: true, perDayMax: 50, loweredRev: 1 })
    for (let i = 0; i < WAITING_SINGLES_MAX; i++) await cardWith(db, clock, singles(3, 10 * i + 1))
    expect(await askSteps(db, clock, singles(2, 100))).toMatchObject({ outcome: 'refused', reason: 'too_many_waiting' })
    expect(await askSteps(db, clock, [remove(1), tag([100])])).toMatchObject({ outcome: 'refused', reason: 'too_many_waiting' })
    await cardWith(db, clock, [remove(1), tag(range(4, 100))])
  })

  it('a batch step holds no more than a batch card may', async () => {
    await fixWorld(db, { batchMax: 6 })
    expect(await askSteps(db, clock, [tag([1]), tag(range(7, 10))])).toMatchObject({ outcome: 'refused', reason: 'batch_full', step: 2 })
    await cardWith(db, clock, [tag([1]), tag(range(6, 10))])
    // Lowered between the check and the insert: refused by name, nothing stored.
    const before = await rows()
    const lowered = aroundBatch(db, { before: async () => { await ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50, bulkThreshold: 3, batchMax: 4 }) } })
    expect(await askSteps(lowered, clock, [tag([30]), tag(range(6, 40))])).toMatchObject({ outcome: 'refused', reason: 'batch_full', step: 2 })
    expect(await rows()).toBe(before)
  })
})

describe('what a yes covers (failure 4)', () => {
  const answer = (id: string, input: Partial<Parameters<ReturnType<typeof port>['answer']>[2]>, who: Parameters<ReturnType<typeof port>['answer']>[0] = ME) =>
    port(db, clock).answer(who, id, { choice: 'approve', ifRev: 0, ...input })

  it('one yes approves every step, one task sends them, one line a step', async () => {
    const card = await cardWith(db, clock, [tag([1]), tag(range(5, 10)), tag([2])])
    const from = await lastLineId(db)
    const scheduled: { id: string; atMs: number }[] = []
    const r = await port(db, clock, scheduled).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 3 })
    expect(r).toMatchObject({ action: { id: card.id, state: 'approved', approved_by: ASKER } })
    expect(await statesOf(db, card.id)).toEqual(['approved', 'approved', 'approved'])
    expect((await rowsOf(db, card.id)).map(s => [s.approved_rev === s.rev, s.approved_upto])).toEqual([[true, null], [true, 5], [true, null]])
    expect(scheduled).toEqual([{ id: card.id, atMs: T0 }])
    expect((await linesSince(db, from)).map(l => l.action)).toEqual(Array(3).fill('action.answered'))
    // A second answer to the card as it was is a conflict.
    expect(await answer(card.id, { ifRev: card.rev, steps: 3 })).toMatchObject({ refused: { code: 'conflict' } })
  })

  it('a stale revision or another count of steps changes nothing', async () => {
    const card = await cardWith(db, clock, two())
    for (const o of [{ ifRev: card.rev - 1, steps: 2 }, { ifRev: card.rev + 1, steps: 2 }, { ifRev: card.rev, steps: 1 }, { ifRev: card.rev, steps: 3 }]) expect(await answer(card.id, o)).toMatchObject({ refused: { code: 'conflict' } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
  })

  it('a step changed, withdrawn or added since is a conflict', async () => {
    const card = await cardWith(db, clock, two())
    const [, second] = await rowsOf(db, card.id)
    await db.prepare('UPDATE outbox_actions SET rev = rev + 1 WHERE id = ?').bind(second!.id).run()
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict' } })
    // Even at the revision it has now, a group with a step that no longer waits isn't the card a person was shown.
    await db.prepare("UPDATE outbox_actions SET state = 'withdrawn' WHERE id = ?").bind(second!.id).run()
    expect(await answer(card.id, { ifRev: card.rev + 1, steps: 2 })).toMatchObject({ refused: { code: 'conflict' } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'withdrawn'])

    const other = await cardWith(db, clock, [tag([3]), tag([4])])
    const loose = await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([5]), { mode: 'tool' })
    if (loose.outcome !== 'waiting') throw new Error(loose.outcome)
    await db.prepare('UPDATE outbox_actions SET group_id = ?, group_step = 3 WHERE id = ?').bind(other.id, loose.action.id).run()
    expect(await answer(other.id, { ifRev: other.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict' } })
    expect(await statesOf(db, other.id)).toEqual(['waiting', 'waiting', 'waiting'])
  })

  it('a client that doesn’t know steps can’t answer one, and only Approve and No are choices', async () => {
    const card = await cardWith(db, clock, two())
    expect(await answer(card.id, { ifRev: card.rev })).toMatchObject({ refused: { code: 'invalid' } })
    for (const choice of ['always', 'once'] as const) expect(await answer(card.id, { choice, ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'invalid' } })
    expect(await answer(card.id, { ifRev: card.rev, steps: 2, upTo: 2, totals: { records: 2, units: 2 } })).toMatchObject({ refused: { code: 'invalid' } })
    const single = await port(db, clock).request(requestCtx({ nowMs: now, chatId: FIX }), tag([9]), { mode: 'tool' })
    if (single.outcome !== 'waiting') throw new Error(single.outcome)
    expect(await answer(single.action.id, { ifRev: single.action.rev, steps: 1 })).toMatchObject({ refused: { code: 'invalid' } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
  })

  it('a step past a limit an Admin lowered since is refused with the limit, and no step is approved', async () => {
    await ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50 })
    const code = { operation: 'shopify.discount.create', args: { code: 'WINTER20', percentOff: 20, endsAt: new Date(now + 86_400_000).toISOString(), usageLimit: 500 } } as const
    const card = await cardWith(db, clock, [tag([1]), code])
    await ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 2, unitsMax: 10 })
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict', reason: 'over_limit', detail: expect.stringContaining('at most 10% off') } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
  })

  const CODE = { operation: 'shopify.discount.create', args: { code: 'WINTER20', percentOff: 20, endsAt: new Date(T0 + 30 * 86_400_000).toISOString(), usageLimit: 500 } } as const
  const codes = async (key: 't:discount_uses' | 't:discount_days', value: string) => {
    await db.prepare(
      `INSERT INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', ?, ?, 1, 0, 'm_admin', 'req-code')
       ON CONFLICT (owner, key) DO UPDATE SET value_json = excluded.value_json, rev = rev + 1`,
    ).bind(key, JSON.stringify(value)).run()
  }
  const shownNow = async (id: string) => (await cardsOf(db, [(await outboxStore({ db }).get(ME, id))!], ME, now))[0]!

  it('a discount limit lowered between the check and the approval still stops it, and the card then names the limit', async () => {
    await ceiling(db, 'shopify.discount.create', { enabled: true, perDayMax: 50, loweredRev: 1, unitsMax: 50 })
    await db.prepare("DELETE FROM settings WHERE key LIKE 't:discount_%'").run()
    const card = await cardWith(db, clock, [tag([1]), CODE])
    expect((await shownNow(card.id)).can.approve).toBe(true)
    const racing = aroundBatch(db, { before: () => codes('t:discount_uses', '100') })
    expect(await port(racing, clock).answer(ME, card.id, { choice: 'approve', ifRev: card.rev, steps: 2 })).toEqual({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
    expect(await shownNow(card.id)).toMatchObject({ lapsed: expect.stringContaining('at most 100 times in all'), can: { approve: false, deny: true } })
    await codes('t:discount_uses', '500')
    expect((await shownNow(card.id)).lapsed).toBeUndefined()
    expect((await shownNow(card.id)).can.approve).toBe(true)
    await codes('t:discount_days', '14 days')
    expect(await shownNow(card.id)).toMatchObject({ lapsed: expect.stringContaining('at most 14 days from now'), can: { approve: false } })
  })

  it('a card with a step whose action is switched off says so and offers no Approve, until it is on again', async () => {
    const set = (enabled: boolean) => ceiling(db, 'shopify.order.hold', { enabled, perDayMax: 50, loweredRev: 1 })
    const card = await cardWith(db, clock, [tag([1]), hold(2)])
    await set(false)
    expect(await shownNow(card.id)).toMatchObject({ lapsed: STEP_OFF_TEXT, can: { approve: false, deny: true } })
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toEqual({ refused: { code: 'conflict', reason: 'over_limit', detail: STEP_OFF_TEXT } })
    await set(true)
    expect((await shownNow(card.id)).lapsed).toBeUndefined()
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ action: { state: 'approved' } })
  })

  it('a card sent back over a limit names the step still past it, to whoever reads it, not the first step the raised limit now takes', async () => {
    const set = (unitsMax: number, loweredRev: number) => ceiling(db, 'shopify.order.tag_add', { enabled: true, perDayMax: 50, loweredRev, unitsMax, bulkThreshold: 5, batchMax: 100 })
    const shown = async (viewer: Viewer = ME) => (await cardsOf(db, [(await outboxStore({ db }).get(ME, id))!], viewer, now))[0]!
    await set(5, 1)
    const { id, rev } = await cardWith(db, clock, [tag([1, 2, 3]), tag([4, 5, 6, 7])])
    expect(await answer(id, { ifRev: rev, steps: 2 })).toMatchObject({ action: { state: 'approved' } })
    await set(2, 2)
    now += 60_000
    await drain(db, id, stepHub(db, () => 'ok').gateway, clock)
    expect(await statesOf(db, id)).toEqual(['waiting', 'waiting'])
    await set(3, 3)
    expect(await shown()).toMatchObject({ lapsed: LAPSE_TEXT.over_limit, can: { approve: false, deny: true } })
    expect((await shown(AN_ADMIN)).lapsed).toBe(LAPSE_TEXT.over_limit)
    await set(4, 4)
    expect(await shown()).toMatchObject({ lapsed: LIMIT_RAISED_TEXT, can: { approve: true } })
  })

  it('nothing is approved while the agent is paused, a step’s tool is off or a call is over the limit; No still works', async () => {
    const card = await cardWith(db, clock, two())
    await db.prepare('UPDATE outbox_gate SET paused = 1 WHERE id = 1').run()
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict', reason: 'paused' } })
    await db.prepare('UPDATE outbox_gate SET paused = 0 WHERE id = 1').run()
    await ceiling(db, 'shopify.order.tag_add', { enabled: false, perDayMax: 50, loweredRev: 1 })
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict', reason: 'over_limit' } })
    expect(await answer(card.id, { choice: 'deny', ifRev: card.rev, steps: 2 })).toMatchObject({ action: { state: 'denied' } })
    expect(await statesOf(db, card.id)).toEqual(['denied', 'denied'])
  })

  it('a deleted task’s card and one past its time take no answer', async () => {
    const card = await cardWith(db, clock, two())
    now = card.expires_at_ms
    expect(await answer(card.id, { ifRev: card.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict' } })
    now = T0
    await openStores(env).chats.markDeleted([FIX], ASKER, { requestId: fresh('req'), nowMs: now, actorId: ASKER })
    expect(await statesOf(db, card.id)).toEqual(['withdrawn', 'withdrawn'])
    const after = (await outboxStore({ db }).get(ME, card.id))!
    expect(await answer(card.id, { ifRev: after.rev, steps: 2 })).toMatchObject({ refused: { code: 'conflict' } })
  })
})

describe('who may answer (failure 5)', () => {
  const answer = (id: string, rev: number, who: Parameters<ReturnType<typeof port>['answer']>[0], steps = 2) => port(db, clock).answer(who, id, { choice: 'approve', ifRev: rev, steps })
  /** "Members can use changes" as an Admin sets it in Settings, on this connection or on none. */
  const mark = async (value: string | null) => {
    const rev = await db.prepare("SELECT rev FROM settings WHERE owner = 'brand' AND key = ?").bind(MEMBERS_APPROVE_KEY).first<number>('rev')
    expect(await openStores(env).settings.write({ owner: 'brand', scope: 'brand', key: MEMBERS_APPROVE_KEY, value, ifRev: rev ?? 0 }, { nowMs: now, actorId: ADMIN, requestId: fresh('req') })).toHaveProperty('ok')
  }

  it('one step only an admin may approve makes the whole card the admins’', async () => {
    const card = await cardWith(db, clock, [tag([1]), note('Back in stock on Friday')])
    expect((await rowsOf(db, card.id)).map(r => [r.approver_kind, r.approver])).toEqual([['admins', ADMINS_APPROVER], ['admins', ADMINS_APPROVER]])
    expect(await answer(card.id, card.rev, ME)).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await answer(card.id, card.rev, { memberId: OTHER, role: 'member' })).toMatchObject({ refused: { code: expect.stringMatching(/forbidden|not_found/) } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
    expect(await answer(card.id, card.rev, AN_ADMIN)).toMatchObject({ action: { state: 'approved', approved_by: ADMIN } })
  })

  it('nobody but the asker answers a card that is theirs, admins included', async () => {
    const card = await cardWith(db, clock, two())
    for (const who of [{ memberId: OTHER, role: 'member' as const }, AN_ADMIN]) expect(await answer(card.id, card.rev, who)).toMatchObject({ refused: expect.anything() })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
  })

  it('a rule changed for one step while the card waits hands all of it over, each with its line, and the old answer conflicts', async () => {
    await mark(NOTES.accountId)
    const card = await cardWith(db, clock, [tag([1]), note('On its way'), tag([2])])
    expect((await rowsOf(db, card.id)).map(r => r.approver_kind)).toEqual(['person', 'person', 'person'])
    const from = await lastLineId(db)
    await mark(null)
    const steps = await rowsOf(db, card.id)
    expect(steps.map(r => [r.approver_kind, r.approver])).toEqual(Array(3).fill(['admins', ADMINS_APPROVER]))
    expect((await linesSince(db, from)).filter(l => l.action === 'action.handed_over').map(l => l.target_id).sort()).toEqual(steps.map(s => s.id).sort())
    expect(await answer(card.id, card.rev, AN_ADMIN, 3)).toMatchObject({ refused: { code: 'conflict' } })
    const now2 = (await outboxStore({ db }).get(AN_ADMIN, card.id))!
    expect(await answer(card.id, now2.rev, ME, 3)).toMatchObject({ refused: { code: 'forbidden' } })
    expect(await answer(card.id, now2.rev, AN_ADMIN, 3)).toMatchObject({ action: { state: 'approved' } })
  })

  it('covered by the mark, the member who asked answers all of it', async () => {
    await mark(NOTES.accountId)
    const card = await cardWith(db, clock, [tag([1]), note('On its way')])
    expect(await answer(card.id, card.rev, ME)).toMatchObject({ action: { state: 'approved', approved_by: ASKER } })
  })
})

describe('Change something (failure 6)', () => {
  it('declines every step and keeps the note once, on the card', async () => {
    const card = await cardWith(db, clock, two())
    const r = await port(db, clock).answer(ME, card.id, { choice: 'deny', ifRev: card.rev, steps: 2, changeNote: 'Order 3, not 2' })
    expect(r).toMatchObject({ action: { state: 'denied', change_note: 'Order 3, not 2', change_note_by: ASKER } })
    expect((await rowsOf(db, card.id)).map(s => [s.state, s.change_note])).toEqual([['denied', 'Order 3, not 2'], ['denied', null]])
    const [view] = await outboxStore({ db }).cards(ME, [(await outboxStore({ db }).get(ME, card.id))!], now)
    expect(view).toMatchObject({ state: 'denied', changeNote: 'Order 3, not 2', can: { approve: false, deny: false } })
  })
})

describe('never a step on its own (failure 7)', () => {
  it('a step’s own id finds the whole card and takes no answer; the card is taken back whole and never undone', async () => {
    const card = await cardWith(db, clock, two())
    const second = (await rowsOf(db, card.id))[1]!
    expect((await outboxStore({ db }).get(ME, second.id))!.id).toBe(card.id)
    for (const rev of [second.rev, card.rev]) {
      expect(await port(db, clock).answer(ME, second.id, { choice: 'approve', ifRev: rev, steps: 2 })).toMatchObject({ refused: { code: 'not_found' } })
      expect(await port(db, clock).withdraw({ kind: 'agent', chatId: FIX, turnId: 't_ob' }, second.id, { ifRev: rev })).toMatchObject({ refused: { code: 'not_found' } })
    }
    expect(await port(db, clock).withdraw({ kind: 'agent', chatId: 'c_other', turnId: 't_ob' }, card.id, { ifRev: card.rev })).toMatchObject({ refused: expect.anything() })
    expect(await port(db, clock).withdraw({ kind: 'agent', chatId: FIX, turnId: 't_ob' }, card.id, { ifRev: card.rev - 1 })).toMatchObject({ refused: { code: 'conflict' } })
    expect(await statesOf(db, card.id)).toEqual(['waiting', 'waiting'])
    expect(await port(db, clock).withdraw({ kind: 'agent', chatId: FIX, turnId: 't_ob' }, card.id, { ifRev: card.rev })).toMatchObject({ action: { state: 'withdrawn' } })
    expect(await statesOf(db, card.id)).toEqual(['withdrawn', 'withdrawn'])

    const again = await cardWith(db, clock, two())
    const yes = await port(db, clock).answer(ME, again.id, { choice: 'approve', ifRev: again.rev, steps: 2 })
    if (!('action' in yes)) throw new Error('refused')
    for (const id of (await rowsOf(db, again.id)).map(r => r.id)) expect(await port(db, clock).undo(ME, id, { ifRev: yes.action.rev })).toMatchObject({ refused: { code: 'invalid' } })
    expect((await rowOf(db, again.id))!.state).toBe('approved')
  })
})

describe('the card the API returns', () => {
  it('holds each step as its own card would, the group’s state and no "Always allow"', async () => {
    const card = await cardWith(db, clock, [tag([1]), tag(range(5, 10))])
    const [view] = await outboxStore({ db }).cards(ME, await outboxStore({ db }).list(ME, { chatId: FIX }), now)
    const steps = await rowsOf(db, card.id)
    expect(view).toMatchObject({
      id: card.id, rev: card.rev, state: 'waiting', title: '2 changes in Shopify (Store A)', records: 6, approverKind: 'person', nudgeAlways: false,
      can: { approve: true, deny: true, allowOnce: false, alwaysAllow: false, undo: false, resolve: false },
      steps: {
        counts: { done: 0, failed: 0, unclear: 0, notRun: 0 },
        items: [
          { n: 1, id: steps[0]!.id, rev: 1, state: 'waiting', records: 1, canResolve: false },
          { n: 2, id: steps[1]!.id, rev: 1, state: 'waiting', records: 5, batch: { itemCount: 5 } },
        ],
      },
    })
    for (const k of ['alwaysCovers', 'levelTool', 'guardrail', 'batch', 'result']) expect(view).not.toHaveProperty(k)
    expect(view!.lines).toEqual(view!.steps!.items.map(s => `${s.n}. ${s.summary}`))
  })

  it('answered through the route a single card has: with the steps it showed, never without, and a stale one gets the card as it is', async () => {
    const card = await cardWith(db, clock, two())
    const pokes: unknown[] = []
    const agent = { get: () => ({ poke: async (t: unknown) => { pokes.push(t) }, actionChanged: async () => {} }), idFromName: () => 'id', getByName: () => ({ poke: async (t: unknown) => { pokes.push(t) }, actionChanged: async () => {} }) }
    const post = async (body: Record<string, unknown>) => {
      const { c } = ctx(openStores(env), personPrincipal(ASKER, 'member'), { method: 'POST', path: `/api/actions/${card.id}/answer`, params: { id: card.id }, body, nowMs: now })
      const res = await answerAction({ ...c, env: { ...env, BRAND_AGENT: agent as unknown as Env['BRAND_AGENT'] } })
      return { status: res.status, body: await res.json() }
    }
    expect((await post({ choice: 'approve', ifRev: card.rev })).status).toBe(400)
    expect(await post({ choice: 'approve', ifRev: card.rev + 1, steps: 2 })).toMatchObject({ status: 409, body: { error: { code: 'conflict', current: { id: card.id, rev: card.rev, state: 'waiting', steps: { items: [{ n: 1 }, { n: 2 }] } } } } })
    expect(await post({ choice: 'approve', ifRev: card.rev, steps: 2 })).toMatchObject({ status: 200, body: { id: card.id, state: 'approved', steps: { items: [{ state: 'queued' }, { state: 'queued' }] } } })
    expect(pokes).toEqual([{ kind: 'outbox-send', id: `outbox-send:${card.id}`, dueAtMs: T0 }])
  })
})
