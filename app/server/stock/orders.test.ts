// A purchase order from the agent's call to the stock coming in. Ways it can fail:
//  1. an approval answered twice, a send tried again or a repeated write makes a second order or a second file (property);
//  2. the order is made from a guess: a product, supplier, price or delivery day nobody gave, or two suppliers on one order;
//  3. it is covered by "Always allow", asks an account or a limit it doesn't have, or reaches the hub;
//  4. the next check asks again for stock already ordered, or never asks once the order's day passed without it;
//  5. stock that came in still counts as on its way, units sold before the stock read count as delivered, an order closes on
//     stock that may be another order's (property), or a closed order still counts;
//  6. a write that failed leaves half an order, or says one was made;
//  7. the file isn't in the open task until it's loaded again.
import { fc, it as prop } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { read as readBook, utils } from 'xlsx'
import { plusDays } from '../../shared/reorder.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import type { KeyedBucket } from '../db/r2-keys.ts'
import type { DueTask, TaskContext } from '../do/brand-agent/scheduler.ts'
import { wordsFor } from '../egress/action-words.ts'
import { cardOf } from '../outbox/card.ts'
import { outboxSendWith, sendAction } from '../outbox/dispatch.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { purchaseOrderCreate } from '../outbox/operations/purchase-order-create.ts'
import { sweepOutbox } from '../outbox/sweep.ts'
import { ASKER, HUB_FACTS, fresh, notices, outbox, requestCtx, rowOf, world } from '../outbox/test-support.ts'
import { resultsStore } from '../results/store.ts'
import { checkTimeBoxed } from '../testing/time-boxed.ts'
import { lowStockCard } from './card.ts'
import { closeArrived, closeOrder, onOrder, openOrders } from './on-order.ts'
import { orderArgs } from './order-args.ts'
import { makeOrder } from './orders.ts'
import { stockRead } from './plan.ts'
import { quietStock, readStock, sendOrder as send, variant } from './testing/support.ts'
import type { StockOf } from './testing/support.ts'

const db = env.DB
/** 7:30 AM in New York on Nov 16, 2026. */
const NOW = Date.parse('2026-11-16T12:30:00Z')
const TODAY = '2026-11-16'
const DAY_MS = 86_400_000
const TZ = 'America/New_York'
const CHAT = 'c_po_chat'
const PACK: StockOf = { id: 1, sku: 'RIDGE-30', title: 'Ridge 30L Pack', sold: 294, available: 190, vendor: 'Kestrel Supply', cost: 3850 }

const save = (v: string, fact: string, value: unknown) => db.prepare("INSERT OR REPLACE INTO product_supply (variant_id, fact, value_json, set_by, set_at_ms) VALUES (?, ?, ?, 'm_system', 1)").bind(v, fact, JSON.stringify(value)).run()
const input = (quantity: number, id = 1) => ({ lines: [{ variant_id: variant(id), quantity }] })
const orders = async () => (await db.prepare('SELECT number, supplier, expected_on, closed_why FROM purchase_orders ORDER BY number').all()).results
const files = async () => (await db.prepare("SELECT name, path, turn_id, state, r2_key, bytes FROM chat_files WHERE chat_id = ? AND name LIKE 'PO-%' ORDER BY name").bind(CHAT).all<{ name: string; path: string; turn_id: string; state: string; r2_key: string; bytes: number }>()).results
/** The low stock plan of a check on `day`, with this stock left and `soldSince` units sold a day since `TODAY`. */
async function checkOn(day: string, available: number, soldADay = 21, incoming = 0) {
  const at = NOW + (Date.parse(day) - Date.parse(TODAY))
  await quietStock(at)
  await db.prepare("UPDATE stock_sales_days SET units_json = json_object(?, ?) WHERE local_date < ? AND local_date >= ?").bind(variant(1), soldADay, day, plusDays(day, -14)).run()
  await db.prepare('UPDATE stock_levels SET available = ?, incoming = ?, read_at_ms = ? WHERE variant_id = ?').bind(available, incoming, at, variant(1)).run()
  const read = (await stockRead(db, TZ, day, at))!
  return { read, card: lowStockCard(read), stock: read.variants[0]!.stock }
}
/** Asked as the actions route does: the arguments filled in, then a card. */
async function ask(raw: Record<string, unknown>, nowMs = NOW) {
  const filled = await orderArgs(db, raw, nowMs)
  if ('why' in filled) throw new Error(filled.why)
  const r = await outbox(db, () => nowMs).request(requestCtx({ nowMs, chatId: CHAT, invocation: { runId: 'r_po', turnId: 't_po', toolUseId: fresh('tu') } }), { operation: 'purchase_order.create', args: filled.args }, { mode: 'tool' })
  if (r.outcome !== 'waiting') throw new Error(`asked: ${r.outcome}`)
  return r.action
}
/** One order, approved and made. */
async function order(quantity: number, nowMs = NOW) {
  const a = await ask(input(quantity), nowMs)
  await outbox(db, () => nowMs).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
  await send(a.id, nowMs)
  return a.id
}

async function setUp(): Promise<void> {
  await world(db)
  await db.batch(['purchase_order_lines', 'purchase_orders', 'product_supply', 'stock_sales_days', 'stock_levels', 'chat_files'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Stock', 1, 1)").bind(CHAT, ASKER).run()
  await db.prepare("INSERT OR REPLACE INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 1, 'm_system', 'req-tz')").bind(JSON.stringify(TZ)).run()
  await readStock(NOW, [PACK, { id: 2, sku: 'CAP', title: 'Trail Cap', sold: 14, available: 90, vendor: 'Fieldhouse Goods', cost: 900 }, { id: 3, sku: null, title: 'Loose Strap', sold: 14, available: 90 }])
  await save(variant(1), 'delivery_days', 14)
}
beforeEach(setUp)

it('orders a stated quantity without recent sales and never counts arrivals from an old level', async () => {
  const later = NOW + 15 * DAY_MS
  await quietStock(later)
  await order(200, later)
  await db.prepare('UPDATE stock_levels SET available = available + 200, read_at_ms = ?').bind(later + DAY_MS).run()
  expect(await openOrders(db, TZ, plusDays(TODAY, 16), later)).toMatchObject([{ lines: [{ quantity: 200, cameIn: null }], arrived: false }])
})

describe('one approval, one order (failure 1)', () => {
  type Step = 'approve' | 'send' | 'make' | 'sweep' | 'deny'
  prop.prop([fc.array(fc.constantFrom<Step>('approve', 'send', 'make', 'sweep', 'deny'), { minLength: 1, maxLength: 10 })], { numRuns: runs('default') })('whatever is answered, sent or tried again makes one order and one file, or none', async steps => {
    await db.batch(['purchase_order_lines', 'purchase_orders', 'chat_files', 'outbox_actions'].map(t => db.prepare(`DELETE FROM ${t}`)))
    const a = await ask(input(996))
    let made = false
    for (const [i, s] of steps.entries()) {
      const at = NOW + i * 1_000
      const row = (await rowOf(db, a.id))!
      if (s === 'approve' || s === 'deny') await outbox(db, () => at).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: s, ifRev: a.rev })
      if (s === 'send') { await send(a.id, at); made ||= row.state === 'approved' }
      // The write again, as after an answer that was lost.
      if (s === 'make' && row.state === 'sent') await makeOrder({ db, bucket: env.FILES, nowMs: at }, row)
      if (s === 'sweep') await sweepOutbox({ db, nowMs: at, state: () => ({ paused: false, pauseGen: 0 }), scheduler: { ensure: () => {} }, notify: notices().notify, requestId: fresh('sweep') })
    }
    expect((await orders()).length).toBe(made ? 1 : 0)
    expect((await files()).length).toBe(made ? 1 : 0)
    expect((await rowOf(db, a.id))!.state === 'sent').toBe(made)
  })
  it('two makers of one approval at once leave one order and one file', async () => {
    const row = (await rowOf(db, (await ask(input(996))).id))!
    const both = await Promise.all([1, 2].map(() => makeOrder({ db, bucket: env.FILES, nowMs: NOW }, row)))
    expect(both.map(b => b.answer)).toEqual(Array(2).fill({ ok: true, value: { ref: 'PO-1 is ready, expected Nov 30. Nothing was sent to Kestrel Supply.' } }))
    expect([(await orders()).length, (await files()).length, both.filter(b => b.file !== null).length]).toEqual([1, 1, 1])
  })
})

it("the send task makes the order and tells the open task about its file, once (failure 7)", async () => {
  // Past the wall clock the task's own permit reads.
  const at = 4_102_444_800_000
  await readStock(at, [PACK])
  const a = await ask(input(996), at)
  await outbox(db, () => at).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
  const told: unknown[] = []
  const ctx = { env: { ...env, DB: db }, nowMs: at, paused: false, pauseGen: 0, scheduler: { schedule: () => {} }, agent: { fileMade: (...x: unknown[]) => { told.push(x) } }, waitUntil: () => {} } as unknown as TaskContext
  const run = () => outboxSendWith(60_000)({ id: sendTaskId(a.id), kind: SEND_KIND } as DueTask, ctx, () => {})
  await run()
  await run()
  expect(told).toEqual([[CHAT, expect.objectContaining({ turnId: 't_po', name: 'PO-1 Kestrel Supply.xlsx' })]])
  expect((await rowOf(db, a.id))!.state).toBe('sent')
})

describe('what is asked and made (failures 2, 3)', () => {
  it('its card carries the order for its table, with no row of its own ids', async () => {
    const card = cardOf(await ask(input(996)), { memberId: ASKER, role: 'member' }, NOW)
    expect(card.purchaseOrder).toEqual({ supplier: 'Kestrel Supply', currency: 'USD', expectedOn: '2026-11-30', deliveryDays: 14, lines: [{ sku: 'RIDGE-30', title: 'Ridge 30L Pack', quantity: 996, unitCost: 3850 }] })
    expect(card.can).toMatchObject({ approve: true, deny: true, allowOnce: false, alwaysAllow: false })
  })
  it('an unclear order is settled only as Inhouse has it on record: made if it is there, not made if it is not (failure 6)', async () => {
    const person = { memberId: ASKER, role: 'member' as const }
    const settle = async (made: boolean) => {
      const a = await ask(input(636))
      await outbox(db, () => NOW).answer(person, a.id, { choice: 'approve', ifRev: a.rev })
      if (made) await send(a.id, NOW)
      await db.prepare("UPDATE outbox_actions SET state = 'needs_check', final_at_ms = NULL, result_json = NULL WHERE id = ?").bind(a.id).run()
      const { rev } = (await rowOf(db, a.id))!
      const [right, wrong] = made ? ['sent', 'failed'] as const : ['failed', 'sent'] as const
      expect(await outbox(db, () => NOW).resolve(person, a.id, { outcome: wrong, ifRev: rev })).toMatchObject({ refused: { code: 'invalid' } })
      expect((await rowOf(db, a.id))!.state).toBe('needs_check')
      expect(await outbox(db, () => NOW).resolve(person, a.id, { outcome: right, ifRev: rev })).toHaveProperty('action')
    }
    await settle(true)
    await settle(false)
    expect(await orders()).toHaveLength(1)
  })
  it('an unclear order a person settles says what became of it, never that it was sent', async () => {
    const row = (await rowOf(db, await order(996)))!
    await db.prepare("UPDATE outbox_actions SET state = 'needs_check', result_json = NULL WHERE id = ?").bind(row.id).run()
    const r = await outbox(db, () => NOW).resolve({ memberId: ASKER, role: 'member' }, row.id, { outcome: 'sent', ifRev: row.rev })
    expect(r).not.toHaveProperty('refused')
    const after = (await rowOf(db, row.id))!
    expect([after.state, cardOf(after, { memberId: ASKER, role: 'member' }, NOW).result]).toEqual(['sent', 'The order was made. Nothing was sent to the supplier.'])
  })
  it('fills in the supplier, the price and the day, and the card says all of it', async () => {
    const a = await ask(input(996))
    expect([a.verdict, a.guardrail, a.approver, a.account_id, a.units, a.grant_id]).toEqual(['exact', 'money', ASKER, 'inhouse', 3_834_600, null])
    expect(JSON.parse(a.card_json)).toEqual({
      title: 'Order 996 units from Kestrel Supply', label: 'Inhouse', nudge: false,
      lines: ['996 × Ridge 30L Pack (RIDGE-30), $38.50 each, $38,346', 'Total: $38,346', 'Expected: 14 days after it’s approved', 'Nothing is sent to the supplier. You get the file and a message to send.'],
    })
    for (const choice of ['once', 'always'] as const) expect(await outbox(db, () => NOW).answer({ memberId: ASKER, role: 'member' }, a.id, { choice, ifRev: a.rev })).toHaveProperty('refused')
  })
  it('puts the same order in the file, in the task it was asked in', async () => {
    await save(variant(1), 'supplier', 'Kestrel / Supply: "North"')
    await order(996)
    const [f] = await files()
    expect(f).toMatchObject({ name: 'PO-1 Kestrel Supply North.xlsx', path: 'outputs/PO-1 Kestrel Supply North.xlsx', turn_id: 't_po', state: 'saved' })
    const bytes = await (await env.FILES.get(f!.r2_key))!.arrayBuffer()
    expect(bytes.byteLength).toBe(f!.bytes)
    expect(utils.sheet_to_json(readBook(bytes).Sheets['PO-1']!, { header: 1, blankrows: false })).toEqual([
      ['Purchase order', 'PO-1'], ['Supplier', 'Kestrel / Supply: "North"'], ['Order date', 'November 16, 2026'], ['Expected', 'November 30, 2026'],
      ['SKU', 'Item', 'Units', 'Each (USD)', 'Cost (USD)'], ['RIDGE-30', 'Ridge 30L Pack', 996, 38.5, 38346], ['', 'Total', 996, '', 38346],
    ])
  })
  it.each<[string, Record<string, unknown>, RegExp]>([
    ['a product nobody read', input(5, 99), /no product with these ids: .*\/99\./],
    ['no supplier', input(5, 3), /there's no supplier for Loose Strap.*supply_save/],
    ['no delivery days', input(5, 2), /there's no delivery time for Trail Cap/],
    ['two suppliers', { lines: [...input(5).lines, ...input(5, 2).lines] }, /2 suppliers \(Kestrel Supply, Fieldhouse Goods\)/],
    ['a day gone by', { ...input(5), expected_on: '2026-11-15' }, /Today is 2026-11-16/],
    ['a product twice', { lines: [...input(5).lines, ...input(6).lines] }, /lines/],
    ['no units', input(0), /quantity/],
    ['a price of its own', { lines: [{ variant_id: variant(1), quantity: 5, unit_cost: 1 }] }, /doesn’t take|field/],
  ])('refuses %s, and says what is missing', async (_name, raw, why) => {
    const r = await orderArgs(db, raw, NOW)
    expect('why' in r ? r.why : 'made').toMatch(why)
  })
  it('counts the days from the order, not from a stock read of an earlier day', async () => {
    expect(await orderArgs(db, input(5), NOW + DAY_MS)).toMatchObject({ args: { expectedOn: '2026-12-01' } })
  })
  it('refuses stock read days ago, and takes a read from before a weekend', async () => {
    expect(await orderArgs(db, input(5), NOW + 3 * DAY_MS)).toHaveProperty('args')
    for (const days of [4, 10]) expect(await orderArgs(db, input(5), NOW + days * DAY_MS)).toEqual({ why: expect.stringContaining(`last read this store's stock ${days} days ago`) })
  })
  it('counts the delivery days from the approval, however late it comes, so its units are on their way until the real day', async () => {
    await save(variant(1), 'delivery_days', 3)
    const a = await ask(input(996))
    const at = NOW + 5 * DAY_MS
    await outbox(db, () => at).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
    await send(a.id, at)
    expect((await orders())[0]).toMatchObject({ expected_on: '2026-11-24' })
    expect(onOrder(await openOrders(db, TZ, '2026-11-21', 0), variant(1), '2026-11-21')).toEqual({ ordered: 996, overdue: null })
    const row = (await rowOf(db, a.id))!
    expect(cardOf(row, { memberId: ASKER, role: 'member' }, at).result).toBe('PO-1 is ready, expected Nov 24. Nothing was sent to Kestrel Supply.')
    const [f] = await files()
    expect(utils.sheet_to_json(readBook(await (await env.FILES.get(f!.r2_key))!.arrayBuffer()).Sheets['PO-1']!, { header: 1, blankrows: false })).toEqual(expect.arrayContaining([['Order date', 'November 21, 2026'], ['Expected', 'November 24, 2026']]))
  })
  it('keeps a day the person named, and makes no order once that day has passed, saying why', async () => {
    const late = async (nowMs: number) => {
      const a = await ask({ ...input(996), expected_on: '2026-11-18' })
      expect(JSON.parse(a.card_json)).toMatchObject({ lines: expect.arrayContaining(['Expected: Nov 18']) })
      await outbox(db, () => nowMs).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
      await send(a.id, nowMs)
      const row = (await rowOf(db, a.id))!
      return { state: row.state, card: cardOf(row, { memberId: ASKER, role: 'member' }, nowMs).result, agent: wordsFor(row, 'Sam', false) }
    }
    expect(await late(NOW + 3 * DAY_MS)).toEqual({
      state: 'failed', card: 'The order wasn’t made: the day it should arrive had passed. Ask for it again with a new day.',
      agent: "The order wasn't made, and nothing was saved: the day it should arrive had passed. Ask the person for a new day.",
    })
    expect([await orders(), await files()]).toEqual([[], []])
    expect(await late(NOW + 2 * DAY_MS)).toMatchObject({ state: 'sent', card: 'PO-1 is ready. Nothing was sent to Kestrel Supply.' })
    expect((await orders())[0]).toMatchObject({ expected_on: '2026-11-18' })
  })
  it('refuses while the stock was never read', async () => {
    await db.prepare('DELETE FROM stock_sales_days').run()
    expect(await orderArgs(db, input(5), NOW)).toMatchObject({ why: expect.stringContaining("hasn't read this store's stock") })
  })
  const from = (chatId: string, toolUseId = 'tu_other', turnId = 't_other') => ({ chatId, toolUseId, turnId })
  it('refuses a product already on an order nobody has answered, whichever task asked, until that one is answered or runs out', async () => {
    const other = (nowMs = NOW) => orderArgs(db, { lines: [...input(5).lines] }, nowMs, from('c_other'))
    const waiting = { why: 'Nothing was asked: an order for Ridge 30L Pack is already waiting to be approved, so another would buy it twice. Leave it off this order, and tell the person.' }
    const first = await ask(input(996))
    expect(await other()).toEqual(waiting)
    // The same task the next day: another expected day, so another payload.
    expect(await orderArgs(db, input(996), NOW + DAY_MS, from(CHAT, 'tu_later'))).toEqual({ why: expect.stringContaining(`(approval_id: ${first.id})`) })
    // The very same call or the very same order there is the card itself, which the outbox answers with.
    expect(await orderArgs(db, input(996), NOW + DAY_MS, from(CHAT, first.tool_use_id!))).toHaveProperty('args')
    expect(await orderArgs(db, input(996), NOW, from(CHAT, 'tu_later'))).toHaveProperty('args')
    await save(variant(2), 'delivery_days', 14)
    expect(await orderArgs(db, input(5, 2), NOW, from('c_other'))).toHaveProperty('args')
    await outbox(db, () => NOW).answer({ memberId: ASKER, role: 'member' }, first.id, { choice: 'deny', ifRev: first.rev })
    expect(await other()).toHaveProperty('args')
    // Approved and not made yet: still one order for the same need.
    const second = await ask(input(996))
    await outbox(db, () => NOW).answer({ memberId: ASKER, role: 'member' }, second.id, { choice: 'approve', ifRev: second.rev })
    expect(await other()).toEqual(waiting)
    await send(second.id, NOW)
    expect(await other()).toHaveProperty('args')
    const third = await ask(input(50))
    const late = third.expires_at_ms
    await readStock(late, [PACK])
    expect(await other(late - 1)).toEqual(waiting)
    expect(await other(late)).toHaveProperty('args')
  })
  it("a change to the task's own waiting order says how to take that one back, and goes through once it is", async () => {
    const first = await ask(input(996))
    const change = () => orderArgs(db, input(500), NOW, from(CHAT, 'tu_later'))
    expect(await change()).toEqual({ why: `Nothing was asked: an order for Ridge 30L Pack already waits for an answer in this task (approval_id: ${first.id}). To change it, take it back with approval_withdraw, then make the order again with the change.` })
    expect(await outbox(db, () => NOW).withdraw({ kind: 'agent', chatId: CHAT, turnId: 't_later' }, first.id, { ifRev: first.rev })).not.toHaveProperty('refused')
    expect(await change()).toMatchObject({ args: { lines: [{ quantity: 500 }] } })
  })
  it('refuses a product on an order made since the plan was read, and takes a top-up asked for from a newer plan', async () => {
    const used = (chatId: string, turnId: string, n: number, tool: string, atMs: number) => db.prepare("INSERT INTO tool_calls (turn_id, n, chat_id, member_id, hook, tool, decision, input_bytes, input_sha256, at_ms) VALUES (?, ?, ?, 'm_system', 'PreToolUse', ?, 'allow', 1, 'x', ?)").bind(turnId, n, chatId, tool, atMs).run()
    await db.prepare('DELETE FROM tool_calls').run()
    const PLAN = 'mcp__inhouse__supply_get'
    await used('c_b', 't_b', 0, PLAN, NOW - 2_000)
    // No plan of its own: its turn began before the order.
    await used('c_c', 't_c', 0, 'mcp__inhouse__memory_search', NOW - 1_000)
    const made = (await rowOf(db, await order(996)))!
    const at = NOW + 60_000
    const stale = { why: 'Nothing was asked: PO-1 for Ridge 30L Pack was made after this plan was read, so it may cover the same need. Read supply_get again and order what is still short, or what the person still wants on top of it.' }
    expect(await orderArgs(db, input(996), at, from('c_b', 'tu_b', 't_b'))).toEqual(stale)
    // The person answered in between: the plan is still the one read before.
    expect(await orderArgs(db, input(996), at, from('c_b', 'tu_b2', 't_b2'))).toEqual(stale)
    expect(await orderArgs(db, input(996), at, from('c_c', 'tu_c', 't_c'))).toEqual(stale)
    // The call that made it, sent again, gets its own order.
    await used(CHAT, 't_po', 0, PLAN, NOW - 1_000)
    expect(await orderArgs(db, input(996), at, from(CHAT, made.tool_use_id!, 't_po'))).toHaveProperty('args')
    // A plan read since, and a turn that began since.
    await used('c_b', 't_b2', 0, PLAN, NOW + 30_000)
    expect(await orderArgs(db, input(50), at, from('c_b', 'tu_b3', 't_b2'))).toHaveProperty('args')
    await used('c_d', 't_d', 0, 'mcp__actions__purchase_order_create', at)
    expect(await orderArgs(db, input(50), at, from('c_d', 'tu_d', 't_d'))).toHaveProperty('args')
    // Another product, and an order that is closed.
    await save(variant(2), 'delivery_days', 14)
    expect(await orderArgs(db, input(5, 2), at, from('c_c', 'tu_c', 't_c'))).toHaveProperty('args')
    await closeOrder(db, 1, 'cancelled', { memberId: ASKER, nowMs: at })
    expect(await orderArgs(db, input(996), at, from('c_c', 'tu_c', 't_c'))).toHaveProperty('args')
  })
  it('needs no connected tool, and never goes to the hub', async () => {
    await db.prepare('DELETE FROM connector_accounts').run()
    const a = await ask(input(12))
    await outbox(db, () => NOW).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
    let called = 0
    const outcome = await sendAction(a.id, {
      db, nowMs: NOW, hub: { runAction: async () => { called++; throw new Error('never') } }, own: async row => (await makeOrder({ db, bucket: env.FILES, nowMs: NOW }, row)).answer,
      notify: notices().notify, requestId: fresh('send'), again: () => {}, gate: { paused: false, pauseGen: 0 },
    })
    expect([outcome.kind, called, HUB_FACTS.some(h => h.accountId === a.account_id)]).toEqual(['sent', 0, false])
  })
  it('asks for a large total in a currency with small units, as for any other', async () => {
    await readStock(NOW, [{ ...PACK, cost: 15_000_000 }], 'IDR')
    const a = await ask(input(100))
    expect([a.state, a.units]).toEqual(['waiting', 1_500_000_000])
    expect(cardOf(a, { memberId: ASKER, role: 'member' }, NOW).purchaseOrder).toMatchObject({ currency: 'IDR', lines: [{ quantity: 100, unitCost: 15_000_000 }] })
  })
  it('sums the money it stands for', () => {
    const args = { supplier: 'S', currency: 'USD', expectedOn: TODAY, lines: [{ variantId: variant(1), sku: null, title: 'A', quantity: 3, unitCost: 250 }, { variantId: variant(2), sku: null, title: 'B', quantity: 1, unitCost: 1 }] }
    expect(purchaseOrderCreate.amount!(args, {} as never)).toEqual({ minor: 751, currency: 'USD' })
  })
})

it('counts in Results as money the brand committed, with its amount for who may open the card', async () => {
  await order(996)
  const money = { what: 'purchase_orders', count: 1, total: { minor: 3_834_600, currency: 'USD' } }
  const r = (await resultsStore({ db }).read('2026-11', { memberId: ASKER, role: 'member' }, NOW))!
  expect([r.money, r.changes.rows.map(c => [c.what, c.done])]).toEqual([[money], [['Order 996 units from Kestrel Supply', 1]]])
  const other = (await resultsStore({ db }).read('2026-11', { memberId: 'm_someone', role: 'member' }, NOW))!
  expect(other.changes.rows.map(c => [c.what, c.money])).toEqual([['Make a purchase order', [{ what: 'purchase_orders', count: 1, currency: 'USD' }]]])
})

describe('a write that failed (failure 6)', () => {
  it('takes the next number when another order took its own meanwhile', async () => {
    const row = (await rowOf(db, (await ask(input(996))).id))!
    const bucket = { put: (async (...x: Parameters<KeyedBucket['put']>) => {
      await db.prepare("INSERT OR IGNORE INTO purchase_orders (number, action_id, supplier, currency, expected_on, created_by, created_at_ms) VALUES (1, 'ac_other', 'Fieldhouse Goods', 'USD', '2026-11-30', 'm_system', 1)").run()
      return env.FILES.put(...x)
    }) as KeyedBucket['put'] }
    expect((await makeOrder({ db, bucket, nowMs: NOW }, row)).answer).toMatchObject({ ok: true, value: { ref: 'PO-2 is ready, expected Nov 30. Nothing was sent to Kestrel Supply.' } })
    expect([(await orders()).map(o => o.number), (await files()).map(f => f.name)]).toEqual([[1, 2], ['PO-2 Kestrel Supply.xlsx']])
  })
  it('leaves nothing, says so and can be asked again', async () => {
    const a = await ask(input(12))
    await outbox(db, () => NOW).answer({ memberId: ASKER, role: 'member' }, a.id, { choice: 'approve', ifRev: a.rev })
    expect(await send(a.id, NOW, { put: async () => { throw new Error('storage is down') } })).toMatchObject({ kind: 'failed' })
    expect([await orders(), await files(), (await rowOf(db, a.id))!.state]).toEqual([[], [], 'failed'])
    await order(12)
    expect(await orders()).toMatchObject([{ number: 1 }])
  })
})

describe('on its way (failures 4, 5)', () => {
  it('the next check does not ask again, until the day passes without the stock, and then names the order', async () => {
    expect(lowStockCard((await stockRead(db, TZ, TODAY, NOW))!)?.title).toMatch(/^Ridge 30L Pack runs out/)
    await order(996)
    expect(await checkOn('2026-11-17', 169)).toMatchObject({ card: null, stock: { ordered: 996 } })
    expect(await checkOn('2026-11-30', 50, 10)).toMatchObject({ card: null, stock: { ordered: 996 } })
    const late = await checkOn('2026-12-01', 40, 10)
    expect(late.stock.ordered).toBe(0)
    expect(late.card?.sub).toMatch(/^PO-1 was due Nov 30\. Tell me if it came in\. Kestrel Supply takes 14 days/)
    expect(late.card?.reorder?.lines[0]?.overdue).toEqual({ order: 1, expectedOn: '2026-11-30' })
  })
  it('counts one delivery once when Shopify has it as incoming too', async () => {
    await order(996)
    expect((await checkOn('2026-11-17', 169, 21, 996)).card).toBe(null)
    expect((await checkOn('2026-11-17', 169, 21, 996)).read.variants[0]!.stock).toMatchObject({ incoming: 996, ordered: 996 })
  })
  it('stops counting what came in, and closes the order once all of it has', async () => {
    await order(996)
    // Five days at 21 a day, then 400 of the 996 arrive. The order's own day isn't counted as sold, so 21 fewer show.
    const some = await checkOn('2026-11-21', 190 - 5 * 21 + 400)
    expect([some.stock.ordered, some.read.orders[0]!.arrived]).toEqual([617, false])
    const all = await checkOn('2026-11-22', 190 - 6 * 21 + 996)
    expect([all.stock.ordered, all.read.orders[0]!.arrived]).toEqual([0, true])
    await closeArrived(db, all.read.orders, NOW + 6 * DAY_MS)
    expect(await orders()).toMatchObject([{ number: 1, closed_why: 'arrived' }])
  })
  /** The stock read on `day` at `available`, with these units sold on the closed days before it, and what each open order has in. */
  async function readOn(day: string, available: number, sold: Record<string, number>) {
    const at = NOW + (Date.parse(day) - Date.parse(TODAY))
    await db.batch([
      ...Object.entries(sold).filter(([d]) => d < day).map(([d, n]) => db.prepare('INSERT OR REPLACE INTO stock_sales_days (local_date, tz, units_json, read_at_ms) VALUES (?, ?, json_object(?, ?), ?)').bind(d, TZ, variant(1), n, at)),
      db.prepare('UPDATE stock_levels SET available = ?, read_at_ms = ? WHERE variant_id = ?').bind(available, at, variant(1)),
    ])
    return { at, open: await openOrders(db, TZ, day, at) }
  }
  const cameIn = (open: Awaited<ReturnType<typeof openOrders>>) => open.map(o => [o.number, o.lines[0]!.cameIn, o.arrived])
  const make = (id: string, quantity: number, nowMs: number, expectedOn = '2026-12-31', lines = [{ variantId: variant(1), sku: null as string | null, title: 'Ridge 30L Pack', quantity, unitCost: 100 }]) => makeOrder({ db, bucket: { put: (async () => null) as unknown as KeyedBucket['put'] }, nowMs }, {
    id, chat_id: CHAT, turn_id: null, asked_by: ASKER,
    args_json: JSON.stringify({ supplier: 'Kestrel Supply', currency: 'USD', expectedOn, lines }),
  })
  it('units sold on the day of the order, before its stock was read, never count as delivered', async () => {
    await readOn(TODAY, 2, {})
    await make('ac_1', 10, NOW)
    expect(cameIn((await readOn('2026-11-17', 2, { [TODAY]: 10 })).open)).toEqual([[1, 0, false]])
  })
  it("a delivery between the stock read and a later day's order never counts as that order's", async () => {
    await readOn(TODAY, 40, {})
    const at = NOW + 10 * DAY_MS
    await make('ac_1', 560, at)
    const day = plusDays(TODAY, 11)
    const sold = Object.fromEntries(Array.from({ length: 11 }, (_, i) => [plusDays(TODAY, i), 10]))
    const read = await readOn(day, 450, sold)
    expect(cameIn(read.open)).toEqual([[1, null, false]])
    await closeArrived(db, read.open, read.at)
    expect(await orders()).toMatchObject([{ number: 1, closed_why: null }])
    expect(onOrder(await openOrders(db, TZ, day, read.at), variant(1), day)).toEqual({ ordered: 560, overdue: null })
  })
  // Each day: the stock read, what sold the days before, what the person says, and the units of an order made then.
  type Told = [order: number, why: 'arrived' | 'cancelled' | 'not_sent']
  const overlapping: [string, { stock: number; sold?: number; close?: Told; order?: number }[], number][] = [
    ['the older one came in part before the newer was made', [{ stock: 0, order: 100 }, { stock: 80, order: 100 }, { stock: 180 }], 20],
    ['the older one, short, is closed as arrived', [{ stock: 0, order: 100 }, { stock: 80, order: 100 }, { stock: 80, close: [1, 'arrived'] }, { stock: 180 }], 20],
    ["a day's sales the older one's count misses", [{ stock: 1_000, order: 100 }, { stock: 970, sold: 30, order: 20 }, { stock: 1_070 }, { stock: 1_070 }], 20],
    ['the older one is closed as arrived while it reads low', [{ stock: 100, order: 20 }, { stock: 93, sold: 7, order: 20 }, { stock: 113, close: [1, 'arrived'] }, { stock: 113 }], 20],
    ['the older one is cancelled while it reads low', [{ stock: 100, order: 20 }, { stock: 93, sold: 7, order: 20 }, { stock: 113, close: [1, 'cancelled'] }, { stock: 113 }], 20],
    ["the older one is cancelled before that morning's sales are known", [{ stock: 1_000, order: 100 }, { stock: 1_000, order: 20 }, { stock: 1_040, close: [1, 'cancelled'] }, { stock: 1_040, sold: 20 }], 20],
    ['the middle one of three is cancelled', [{ stock: 0, order: 100 }, { stock: 0, order: 100 }, { stock: 0, order: 100 }, { stock: 80, close: [2, 'cancelled'] }, { stock: 180, close: [1, 'arrived'] }, { stock: 180 }], 100],
    ['the older one is closed by the person before the newer is made, and lands after that read', [{ stock: 0, order: 20 }, { stock: 0, close: [1, 'arrived'], order: 20 }, { stock: 20 }], 20],
    ['the last units of an order the count closed land before its day', [{ stock: 0, order: 200 }, { stock: 180, order: 20 }, { stock: 200 }], 20],
  ]
  it.each(overlapping)('orders that overlap have no count, and the newer one stays open: %s', async (_name, days, expected) => {
    const sold: Record<string, number> = {}
    let made = 0
    for (const [i, d] of days.entries()) {
      const day = plusDays(TODAY, i)
      sold[plusDays(day, -1)] = d.sold ?? 0
      const { at, open } = await readOn(day, d.stock, sold)
      await closeArrived(db, open, at)
      if (d.close !== undefined) await closeOrder(db, d.close[0], d.close[1], { memberId: ASKER, nowMs: at })
      if (d.order !== undefined) await make(`ac_${++made}`, d.order, at)
    }
    const newest = (await openOrders(db, TZ, plusDays(TODAY, days.length - 1), 0)).at(-1)!
    expect([newest.number, newest.lines[0]!.cameIn, newest.arrived]).toEqual([made, null, false])
    expect(onOrder([newest], variant(1), '2026-12-31').ordered).toBe(expected)
    expect(onOrder([newest], variant(1), '2027-01-01')).toEqual({ ordered: 0, overdue: { order: made, expectedOn: '2026-12-31' } })
  })
  it('orders that overlap count what came in once, and none closes by itself', async () => {
    await readOn(TODAY, 0, {})
    await make('ac_1', 100, NOW, '2026-11-30')
    const day1 = await readOn('2026-11-17', 80, { [TODAY]: 0 })
    expect(cameIn(day1.open)).toEqual([[1, 80, false]])
    await make('ac_2', 100, day1.at, '2026-12-14')
    expect(onOrder(await openOrders(db, TZ, '2026-11-17', day1.at), variant(1), '2026-11-17')).toEqual({ ordered: 120, overdue: null })
    const day2 = await readOn('2026-11-18', 180, { '2026-11-17': 0 })
    expect(cameIn(day2.open)).toEqual([[1, null, false], [2, null, false]])
    expect(onOrder(day2.open, variant(1), '2026-11-18')).toEqual({ ordered: 20, overdue: null })
    // Once the first one's day passed, only the other's units can still be on their way.
    expect(onOrder((await readOn('2026-12-01', 180, {})).open, variant(1), '2026-12-01')).toEqual({ ordered: 20, overdue: { order: 1, expectedOn: '2026-11-30' } })
    expect(onOrder((await readOn('2026-12-01', 80, {})).open, variant(1), '2026-12-01')).toEqual({ ordered: 100, overdue: { order: 1, expectedOn: '2026-11-30' } })
    // All of both in: nothing is on its way, and a person still says what became of each.
    const all = await readOn('2026-12-02', 200, {})
    expect(cameIn(all.open)).toEqual([[1, null, false], [2, null, false]])
    expect(onOrder(all.open, variant(1), '2026-12-02')).toEqual({ ordered: 0, overdue: { order: 1, expectedOn: '2026-11-30' } })
    await closeArrived(db, all.open, all.at)
    expect(await orders()).toMatchObject([{ number: 1, closed_why: null }, { number: 2, closed_why: null }])
  })
  it('stock that was there before a newer overlapping order was made never counts as its delivery', async () => {
    const line = (n: number) => ({ variantId: variant(n), sku: null as string | null, title: `Item ${n}`, quantity: 100, unitCost: 100 })
    await readOn(TODAY, 0, {})
    // The older order stays open for its other line. Its 100 of this product came in, and 100 more from outside Inhouse.
    await make('ac_1', 100, NOW, '2026-12-31', [line(1), line(2)])
    const day1 = await readOn('2026-11-17', 200, { [TODAY]: 0 })
    await make('ac_2', 100, day1.at, '2026-12-31')
    const day2 = await readOn('2026-11-18', 200, { '2026-11-17': 0 })
    expect(day2.open.map(o => [o.number, o.lines.find(l => l.variantId === variant(1))!.cameIn, o.arrived])).toEqual([[1, null, false], [2, null, false]])
    expect(onOrder(day2.open, variant(1), '2026-11-18')).toEqual({ ordered: 100, overdue: null })
  })
  /**
   * Orders of these units made one after the other, each `short` units short at the next day's read and closed by the
   * count there, its day passed before the next one is made. Gives the day after the last, and the stock then.
   */
  async function closedByCount(quantities: number[], short = 0) {
    let day = TODAY
    let stock = 0
    for (const [i, quantity] of quantities.entries()) {
      const { at } = await readOn(day, stock, {})
      await make(`ac_${i + 1}`, quantity, at, plusDays(day, 1))
      stock += quantity - short
      const next = await readOn(plusDays(day, 1), stock, {})
      await closeArrived(db, next.open, next.at)
      day = plusDays(day, 2)
    }
    expect((await orders()).map(o => o.closed_why)).toEqual(quantities.map(() => 'arrived'))
    return { day, stock, made: quantities.length }
  }
  // An order the count closed, its day passed, says nothing about the next one: that one is counted alone, from its own read.
  const before: [string, number[]][] = [['one order', [100]], ['two orders', [100, 100]], ['ten orders', Array<number>(10).fill(100)], ['a larger order', [400]]]
  it.each(before)('a follow-up order that came in closes after a stock correction, with %s the count closed before it', async (_name, quantities) => {
    const past = await closedByCount(quantities)
    // 40 units written off (damage, a stocktake) before the new order is made.
    const { at } = await readOn(past.day, past.stock - 40, {})
    await make('ac_new', 100, at, plusDays(past.day, 20))
    const next = await readOn(plusDays(past.day, 1), past.stock + 60, {})
    expect(cameIn(next.open)).toEqual([[past.made + 1, 100, true]])
    expect(onOrder(next.open, variant(1), plusDays(past.day, 1))).toEqual({ ordered: 0, overdue: null })
    await closeArrived(db, next.open, next.at)
    expect((await orders()).at(-1)).toMatchObject({ number: past.made + 1, closed_why: 'arrived' })
  })
  it.each(before)('a follow-up order that came in closes after an order made a day after its stock read, with %s the count closed before it', async (_name, quantities) => {
    const past = await closedByCount(quantities)
    const { at: read } = await readOn(past.day, past.stock, {})
    await make('ac_late', 100, read + DAY_MS, plusDays(past.day, 20))
    await closeOrder(db, past.made + 1, 'arrived', { memberId: ASKER, nowMs: read + DAY_MS })
    const day = plusDays(past.day, 2)
    const { at } = await readOn(day, past.stock, {})
    await make('ac_new', 100, at, plusDays(day, 20))
    const next = await readOn(plusDays(day, 1), past.stock + 100, {})
    expect(cameIn(next.open)).toEqual([[past.made + 2, 100, true]])
    expect(onOrder(next.open, variant(1), plusDays(day, 1))).toEqual({ ordered: 0, overdue: null })
    await closeArrived(db, next.open, next.at)
    expect((await orders()).at(-1)).toMatchObject({ number: past.made + 2, closed_why: 'arrived' })
  })
  it.each(before)('a restock outside Inhouse before a new order is made never counts as its delivery, with %s the count closed before it', async (_name, quantities) => {
    const past = await closedByCount(quantities)
    const { at } = await readOn(past.day, past.stock + 200, {})
    await make('ac_new', 100, at, plusDays(past.day, 20))
    const next = await readOn(plusDays(past.day, 1), past.stock + 200, {})
    expect(cameIn(next.open)).toEqual([[past.made + 1, 0, false]])
    expect(onOrder(next.open, variant(1), plusDays(past.day, 1))).toEqual({ ordered: 100, overdue: null })
    await closeArrived(db, next.open, next.at)
    expect((await orders()).at(-1)).toMatchObject({ number: past.made + 1, closed_why: null })
  })
  it('a follow-up order that came in closes when the order before it read short by sales its count missed', async () => {
    await readOn(TODAY, 50, {})
    await make('ac_1', 100, NOW, '2026-11-17')
    // All 100 came in. 6 sold on the order's own day after the read, so it reads 94.
    const day1 = await readOn('2026-11-17', 144, { [TODAY]: 6 })
    expect(cameIn(day1.open)).toEqual([[1, 94, true]])
    await closeArrived(db, day1.open, day1.at)
    const day2 = await readOn('2026-11-18', 144, { '2026-11-17': 0 })
    await make('ac_2', 100, day2.at, '2026-12-10')
    // All 100 came in, and 5 sold this morning before the read.
    const day3 = await readOn('2026-11-19', 239, { '2026-11-18': 0 })
    expect(cameIn(day3.open)).toEqual([[2, 95, true]])
    expect(onOrder(day3.open, variant(1), '2026-11-19')).toEqual({ ordered: 0, overdue: null })
  })
  // The case left (on-order.ts): the stock reads the same whether an old order's last units landed late or the new order's own did.
  it('the last units of orders the count closed, landing after their day, count as a new order\'s', async () => {
    const past = await closedByCount([100, 100, 100], 10)
    const { at } = await readOn(past.day, past.stock, {})
    await make('ac_new', 100, at, plusDays(past.day, 20))
    // The 30 units the three were short land, and none of the new order.
    const late = await readOn(plusDays(past.day, 1), past.stock + 30, {})
    expect(cameIn(late.open)).toEqual([[4, 30, false]])
    expect(onOrder(late.open, variant(1), plusDays(past.day, 1))).toEqual({ ordered: 70, overdue: null })
    // Then its own 100: it closes, as it should.
    expect(cameIn((await readOn(plusDays(past.day, 2), past.stock + 130, {})).open)).toEqual([[4, 100, true]])
  })
  it('the last units of an order the count closed, landing after its day, close a new order no larger than them', async () => {
    await readOn(TODAY, 0, {})
    await make('ac_1', 200, NOW, '2026-11-18')
    const day1 = await readOn('2026-11-17', 180, { [TODAY]: 0 })
    await closeArrived(db, day1.open, day1.at)
    const day5 = await readOn('2026-11-21', 180, {})
    await make('ac_2', 20, day5.at, '2026-12-10')
    expect(cameIn((await readOn('2026-11-22', 200, {})).open)).toEqual([[2, 20, true]])
  })
  it('is counted again once the other was never sent, or came in before its first read', async () => {
    await readOn(TODAY, 0, {})
    await make('ac_1', 100, NOW)
    await make('ac_2', 100, NOW)
    await closeOrder(db, 1, 'not_sent', { memberId: ASKER, nowMs: NOW })
    const { at, open } = await readOn('2026-11-17', 100, { [TODAY]: 0 })
    expect(cameIn(open)).toEqual([[2, 100, true]])
    await closeOrder(db, 2, 'arrived', { memberId: ASKER, nowMs: at })
    const next = await readOn('2026-11-18', 100, { '2026-11-17': 0 })
    await make('ac_3', 50, next.at)
    expect(cameIn((await readOn('2026-11-19', 150, { '2026-11-18': 0 })).open)).toEqual([[3, 50, true]])
  })
  it('an order with one line that overlaps never closes by itself, and its other lines keep their count', async () => {
    const line = (n: number) => ({ variantId: variant(n), sku: null, title: `Item ${n}`, quantity: 100, unitCost: 100 })
    const both = async (day: string, n: number) => {
      const { at } = await readOn(day, n, {})
      await db.prepare('UPDATE stock_levels SET available = ?, read_at_ms = ? WHERE variant_id = ?').bind(n, at, variant(2)).run()
      return openOrders(db, TZ, day, at)
    }
    await both(TODAY, 0)
    await make('ac_1', 100, NOW, '2026-12-31', [line(1), line(2)])
    await make('ac_2', 100, NOW)
    expect((await both('2026-11-17', 100)).map(o => [o.number, ...o.lines.map(l => l.cameIn), o.arrived])).toEqual([[1, null, 100, false], [2, null, false]])
  })
  const units = fc.integer({ min: 0, max: 30 })
  const aDay = fc.record({
    early: units, late: units, order: fc.option(fc.record({ quantity: fc.integer({ min: 10, max: 200 }), days: fc.integer({ min: 0, max: 4 }) }), { freq: 2 }),
    came: fc.array(fc.record({ order: fc.nat(3), percent: fc.integer({ min: 1, max: 100 }), late: fc.boolean() }), { maxLength: 4 }),
    close: fc.option(fc.record({ order: fc.nat(3), why: fc.constantFrom('arrived' as const, 'cancelled' as const, 'not_sent' as const) }), { freq: 3 }),
  })
  it('no order closes by itself unless nine tenths of its own units came in, and before its day what is still out counts as on its way', async () => {
    // Time-boxed with a floor: a run is up to nine days of D1 round trips and order writes, which a loaded CI runner can
    // stretch past the test timeout with no counterexample. `setUp` stands in for the hook a plain property runs per case.
    await checkTimeBoxed('orders close by themselves', fc.asyncProperty(fc.array(aDay, { minLength: 3, maxLength: 9 }), async days => {
      await setUp()
      await db.batch(['purchase_order_lines', 'purchase_orders', 'chat_files', 'stock_sales_days'].map(t => db.prepare(`DELETE FROM ${t}`)))
      const sold: Record<string, number> = {}
      const all: { quantity: number; own: number; day: string; closed: 'no' | 'count' | 'person' }[] = []
      let stock = 1_000
      for (const [i, d] of days.entries()) {
        const day = plusDays(TODAY, i)
        const deliver = (late: boolean) => {
          for (const c of d.came) {
            const o = all[c.order]
            // Nothing comes in once a person closed it. Nor after its own day once the count did: that is the case the count can't
            // tell from a small new order's stock (on-order.ts).
            if (c.late !== late || o === undefined || o.closed === 'person' || (o.closed === 'count' && day > o.day)) continue
            const n = Math.ceil((o.quantity - o.own) * c.percent / 100)
            o.own += n
            stock += n
          }
        }
        deliver(false)
        stock -= d.early
        const { at, open } = await readOn(day, stock, sold)
        for (const o of open.filter(x => x.arrived)) {
          const own = all[o.number - 1]!
          expect(own.own * 10, `PO-${o.number} on ${day}`).toBeGreaterThanOrEqual(own.quantity * 9)
          own.closed = 'count'
        }
        await closeArrived(db, open, at)
        const out = all.filter(o => o.closed === 'no' && o.day >= day).reduce((n, o) => n + o.quantity - o.own, 0)
        expect(onOrder(await openOrders(db, TZ, day, at), variant(1), day).ordered).toBeGreaterThanOrEqual(out)
        const said = d.close === null ? undefined : all[d.close.order]
        if (said?.closed === 'no' && (d.close!.why !== 'not_sent' || said.own === 0)) {
          await closeOrder(db, d.close!.order + 1, d.close!.why, { memberId: ASKER, nowMs: at })
          said.closed = 'person'
        }
        if (d.order !== null && all.length < 4) {
          const expected = plusDays(day, d.order.days)
          await make(`ac_${all.length + 1}`, d.order.quantity, at, expected)
          all.push({ quantity: d.order.quantity, own: 0, day: expected, closed: 'no' })
        }
        deliver(true)
        stock -= d.late
        sold[day] = d.early + d.late
      }
    }), { numRuns: runs('default'), floor: Math.ceil(runs('default') / 4), budgetMs: 15_000 })
  })
  /** Units an order alone can read low by: what sold on its first day after the read, and before the read this morning. */
  const quiet = fc.integer({ min: 0, max: 5 })
  prop.prop([fc.integer({ min: 100, max: 400 }), quiet, fc.array(units, { maxLength: 5 }), quiet, fc.boolean()], { numRuns: runs('default') })('an order alone closes at the first read after all of it came in, when the sales its count misses are a tenth of it or less', async (quantity, first, between, morning, late) => {
    await db.batch(['purchase_order_lines', 'purchase_orders', 'chat_files', 'stock_sales_days'].map(t => db.prepare(`DELETE FROM ${t}`)))
    const { at } = await readOn(TODAY, 500, {})
    await make('ac_1', quantity, at)
    // `late`: a read the day before shows none of it yet.
    const sold = Object.fromEntries([first, ...between].map((n, i) => [plusDays(TODAY, i), n]))
    const gone = (days: number[]) => days.reduce((a, b) => a + b, 0)
    const day = plusDays(TODAY, between.length + 1)
    if (late) expect(cameIn((await readOn(plusDays(day, -1), 500 - gone([first, ...between].slice(0, -1)), sold)).open)[0]![2]).toBe(false)
    const { open } = await readOn(day, 500 + quantity - gone([first, ...between]) - morning, sold)
    expect(cameIn(open)).toEqual([[1, quantity - first - morning, true]])
  })
  it.each(['not_sent', 'cancelled'] as const)('an order closed as %s no longer counts, and is closed once', async why => {
    await order(996)
    expect(await closeOrder(db, 1, why, { memberId: ASKER, nowMs: NOW })).toBe(true)
    expect(await closeOrder(db, 1, 'arrived', { memberId: ASKER, nowMs: NOW })).toBe(false)
    expect((await orders())[0]).toMatchObject({ closed_why: why })
    expect((await checkOn('2026-11-17', 169)).card?.title).toMatch(/^Ridge 30L Pack runs out/)
  })
})
