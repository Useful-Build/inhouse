// A purchase order from the agent's call to the stock coming in. Ways it can fail:
//  1. an approval answered twice, a send tried again or a repeated write makes a second order or a second file (property);
//  2. the order is made from a guess: a product, supplier, price or delivery day nobody gave, or two suppliers on one order;
//  3. it is covered by "Always allow", asks an account or a limit it doesn't have, or reaches the hub;
//  4. the next check asks again for stock already ordered, or never asks once the order's day passed without it;
//  5. stock that came in still counts as on its way, one delivery counts for two orders, or a closed order still counts;
//  6. a write that failed leaves half an order, or says one was made;
//  7. the file isn't in the open task until it's loaded again.
import { fc, it as prop } from '@fast-check/vitest'
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import { read as readBook, utils } from 'xlsx'
import { plusDays } from '../../shared/reorder.ts'
import { runs } from '../../shared/testing/prop-runs.ts'
import type { DueTask, TaskContext } from '../do/brand-agent/scheduler.ts'
import { cardOf } from '../outbox/card.ts'
import { outboxSendWith, sendAction } from '../outbox/dispatch.ts'
import { SEND_KIND, sendTaskId } from '../outbox/send-task.ts'
import { purchaseOrderCreate } from '../outbox/operations/purchase-order-create.ts'
import { sweepOutbox } from '../outbox/sweep.ts'
import { ASKER, HUB_FACTS, fresh, notices, outbox, requestCtx, rowOf, world } from '../outbox/test-support.ts'
import { resultsStore } from '../results/store.ts'
import { lowStockCard } from './card.ts'
import { closeArrived, closeOrder } from './on-order.ts'
import { makeOrder, orderArgs } from './orders.ts'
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
  const filled = await orderArgs(db, raw)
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

beforeEach(async () => {
  await world(db)
  await db.batch(['purchase_order_lines', 'purchase_orders', 'product_supply', 'stock_sales_days', 'stock_levels', 'chat_files'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("INSERT OR IGNORE INTO chats (id, owner_id, title, created_at_ms, last_at_ms) VALUES (?, ?, 'Stock', 1, 1)").bind(CHAT, ASKER).run()
  await db.prepare("INSERT OR REPLACE INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', ?, 1, 1, 'm_system', 'req-tz')").bind(JSON.stringify(TZ)).run()
  await readStock(NOW, [PACK, { id: 2, sku: 'CAP', title: 'Trail Cap', sold: 14, available: 90, vendor: 'Fieldhouse Goods', cost: 900 }, { id: 3, sku: null, title: 'Loose Strap', sold: 14, available: 90 }])
  await save(variant(1), 'delivery_days', 14)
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
    expect(both.map(b => b.answer)).toEqual(Array(2).fill({ ok: true, value: { ref: 'PO-1 is ready. Nothing was sent to Kestrel Supply.' } }))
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
    expect(card.purchaseOrder).toEqual({ supplier: 'Kestrel Supply', currency: 'USD', expectedOn: '2026-11-30', lines: [{ sku: 'RIDGE-30', title: 'Ridge 30L Pack', quantity: 996, unitCost: 3850 }] })
    expect(card.can).toMatchObject({ approve: true, deny: true, allowOnce: false, alwaysAllow: false })
  })
  it('fills in the supplier, the price and the day, and the card says all of it', async () => {
    const a = await ask(input(996))
    expect([a.verdict, a.guardrail, a.approver, a.account_id, a.units, a.grant_id]).toEqual(['exact', 'money', ASKER, 'inhouse', 3_834_600, null])
    expect(JSON.parse(a.card_json)).toEqual({
      title: 'Order 996 units from Kestrel Supply', label: 'Inhouse', nudge: false,
      lines: ['996 × Ridge 30L Pack (RIDGE-30), $38.50 each, $38,346', 'Total: $38,346', 'Expected: Nov 30', 'Nothing is sent to the supplier. You get the file and a message to send.'],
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
    const r = await orderArgs(db, raw)
    expect('why' in r ? r.why : 'made').toMatch(why)
  })
  it('refuses while the stock was never read', async () => {
    await db.prepare('DELETE FROM stock_sales_days').run()
    expect(await orderArgs(db, input(5))).toMatchObject({ why: expect.stringContaining("hasn't read this store's stock") })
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
    expect(late.card?.sub).toMatch(/^PO-1 was expected Nov 30 and hasn't come in\. Kestrel Supply takes 14 days/)
    expect(late.card?.reorder?.lines[0]?.overdue).toEqual({ order: 1, expectedOn: '2026-11-30' })
  })
  it('counts one delivery once when Shopify has it as incoming too', async () => {
    await order(996)
    expect((await checkOn('2026-11-17', 169, 21, 996)).card).toBe(null)
    expect((await checkOn('2026-11-17', 169, 21, 996)).read.variants[0]!.stock).toMatchObject({ incoming: 996, ordered: 996 })
  })
  it('stops counting what came in, and closes the order once all of it has', async () => {
    await order(996)
    // Five days at 21 a day, then 400 of the 996 arrive.
    const some = await checkOn('2026-11-21', 190 - 5 * 21 + 400)
    expect([some.stock.ordered, some.read.orders[0]!.arrived]).toEqual([596, false])
    const all = await checkOn('2026-11-22', 190 - 6 * 21 + 996)
    expect([all.stock.ordered, all.read.orders[0]!.arrived]).toEqual([0, true])
    await closeArrived(db, all.read.orders, NOW + 6 * DAY_MS)
    expect(await orders()).toMatchObject([{ number: 1, closed_why: 'arrived' }])
  })
  it('gives a delivery to the older order, and never to both', async () => {
    await order(500)
    await checkOn('2026-11-17', 169)
    await order(300, NOW + DAY_MS)
    const first = await checkOn('2026-11-20', 190 - 4 * 21 + 500)
    expect(first.read.orders.map(o => o.lines[0]!.cameIn)).toEqual([500, 0])
    await closeArrived(db, first.read.orders, NOW + 4 * DAY_MS)
    const after = await checkOn('2026-11-21', 190 - 5 * 21 + 500)
    expect(after.read.orders.map(o => [o.number, o.lines[0]!.cameIn, o.arrived])).toEqual([[2, 0, false]])
    expect(after.stock.ordered).toBe(300)
  })
  it.each(['not_sent', 'cancelled'] as const)('an order closed as %s no longer counts, and is closed once', async why => {
    await order(996)
    expect(await closeOrder(db, 1, why, { memberId: ASKER, nowMs: NOW })).toBe(true)
    expect(await closeOrder(db, 1, 'arrived', { memberId: ASKER, nowMs: NOW })).toBe(false)
    expect((await orders())[0]).toMatchObject({ closed_why: why })
    expect((await checkOn('2026-11-17', 169)).card?.title).toMatch(/^Ridge 30L Pack runs out/)
  })
})
