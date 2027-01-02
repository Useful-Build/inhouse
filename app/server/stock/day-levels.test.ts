// The stock of each day behind the low stock card's line: recorded by the `stock-reads` task, served on Today's card. Ways it
// can fail, written first:
//  1. a second check of a day adds a row, or an older read replaces a newer one, so the line jumps;
//  2. one shop's card draws another shop's stock; a store connected to read only, which the hub names no shop for, has no
//     line, or one mixed with the next such store's;
//  3. a card with too few days, or of another kind, carries days; the last day isn't the number the card says;
//  4. a product Shopify doesn't count is recorded;
//  5. a read late in the evening is kept under the UTC day, not the brand's;
//  6. the stored days outlive what a card can draw, or go while one still draws them.
import { env } from 'cloudflare:workers'
import { beforeEach, describe, expect, it } from 'vitest'
import type { HubResult } from '../../hub/index/contract.ts'
import { planRetention, runRetention } from '../../ops/retention/retention.ts'
import { periodsFor } from '../../ops/retention/rules.ts'
import { tables } from '../../ops/tables/index.ts'
import { plusDays, reorderCard, reorderOf } from '../../shared/reorder.ts'
import type { DueTask } from '../do/brand-agent/scheduler.ts'
import { FakeScheduler } from '../routines/test-kit.ts'
import { todayStore } from '../today/store.ts'
import { addSlot } from '../today/test-kit.ts'
import { recordDayLevel, stockDaysFor } from './day-levels.ts'
import { STOCK_TASK, stockReads } from './task.ts'
import { variant } from './testing/support.ts'
import { WORDS } from './words.ts'

const db = env.DB
/** 7:30 AM in New York on Nov 16, 2026. */
const NOW = Date.parse('2026-11-16T12:30:00Z')
const TODAY = '2026-11-16'
const HOUR = 3_600_000, DAY = 24 * HOUR

const connect = (shop: string | null, connectedAt = 1) => db.prepare(
  "INSERT OR REPLACE INTO connector_accounts (account_id, connector, last_state, last_state_at_ms, connected_at_ms, shop, req_id) VALUES ('shopify:store', 'shopify', 'connected', 1, ?, ?, 'r')").bind(connectedAt, shop).run()

/** The task of a check claimed at `at`, at a store that sold variants 1 and 2 (2 not counted by Shopify) and has `available` of each. */
async function check(at: number, available: number): Promise<void> {
  const callTool = async (_: unknown, name: string, args: Record<string, unknown>): Promise<HubResult<{ data: unknown }>> => ({ ok: true, value: { data: name === 'stock_levels_page'
    ? { currency: 'USD', gone: [], items: (args.ids as string[]).map(id => ({ id, sku: null, product: 'Cap', variant: 'Large', tracked: id !== variant(2), available, incoming: 0, vendor: null, unitCost: null, createdMs: 0, oversell: false })) }
    : { days: [{ date: args.from, units: [{ variant: '1', n: 1 }, { variant: '2', n: 1 }] }], longOrders: [], nextCursor: null } } })
  const task = { id: STOCK_TASK, kind: STOCK_TASK, dueAtMs: at, payload: { slotKey: `slot-${at}`, claimedAtMs: at } } as unknown as DueTask
  await stockReads(task, { nowMs: at, env: { ...env, HUB: { callTool, listTools: async () => ({ ok: true, value: [] }) } } as unknown as Env, scheduler: new FakeScheduler() } as unknown as Parameters<typeof stockReads>[1])
}
const rows = async () => (await db.prepare('SELECT shop, variant_id, local_date, available, read_at_ms FROM stock_day_levels ORDER BY shop, local_date').all()).results
const row = (shop: string, local_date: string, available: number, read_at_ms: number) => ({ shop, variant_id: variant(1), local_date, available, read_at_ms })
const level = (shop: string, back: number, available: number, v = 1) => recordDayLevel(db, { shop, variantId: variant(v), date: plusDays(TODAY, -back), available, readAtMs: NOW - back * DAY })
const supply = { supplier: null, deliveryDays: null, minOrder: null, packSize: null, unitCost: null }
/** 12 left at 3 a day. */
const { reorder } = reorderOf(TODAY, [{ variantId: variant(1), sku: null, title: 'Cap', stock: { sold: 42, available: 12, incoming: 0, ordered: 0 }, supply, readAtMs: NOW }])!

beforeEach(async () => {
  await db.batch(['stock_day_levels', 'stock_sales_days', 'stock_levels', 'stock_out_days', 'today_items', 'routine_slots', 'tool_calls', 'connector_accounts'].map(t => db.prepare(`DELETE FROM ${t}`)))
  await db.prepare("INSERT OR REPLACE INTO settings (owner, key, value_json, rev, updated_at_ms, updated_by, req_id) VALUES ('brand', 'g:tz', '\"America/New_York\"', 1, 0, 'system', 'req-tz')").run()
})

describe('what a check records', () => {
  it('one row a day for each counted product, the day\'s newest read, and the days before stay as they ended', async () => {
    await connect('store-a')
    await check(NOW - DAY, 20)
    await check(NOW - DAY + 4 * HOUR, 18)
    await check(NOW, 15)
    expect(await rows()).toEqual([row('store-a', '2026-11-15', 18, NOW - DAY + 4 * HOUR), row('store-a', TODAY, 15, NOW)])
    // A read from earlier that day, stored late, changes nothing.
    await recordDayLevel(db, { shop: 'store-a', variantId: variant(1), date: TODAY, available: 99, readAtMs: NOW - 1 }).run()
    expect((await rows())[1]).toEqual(row('store-a', TODAY, 15, NOW))
  })

  it.each([
    ['America/New_York', '2026-11-16T05:00:00Z'],
    ['Asia/Tokyo', '2026-11-15T15:00:00Z'],
  ])('a day ends at the brand\'s own midnight, in %s', async (tz, midnight) => {
    await db.prepare("UPDATE settings SET value_json = ? WHERE key = 'g:tz'").bind(JSON.stringify(tz)).run()
    await connect('store-a')
    const at = Date.parse(midnight), before = at - HOUR / 2, after = at + HOUR / 2
    // Both reads fall on one UTC day.
    expect(new Date(before).getUTCDate()).toBe(new Date(after).getUTCDate())
    await check(before, 20)
    await check(after, 18)
    expect(await rows()).toEqual([row('store-a', '2026-11-15', 20, before), row('store-a', TODAY, 18, after)])
  })

  it('by shop, a store the hub names no shop for by its connection, and none with no store', async () => {
    await connect('store-a')
    await check(NOW, 15)
    await connect('store-b')
    await check(NOW + HOUR, 700)
    await connect(null)
    await check(NOW + 2 * HOUR, 3)
    await connect(null, 2)
    await check(NOW + 3 * HOUR, 4)
    await db.prepare('DELETE FROM connector_accounts').run()
    await check(NOW + 4 * HOUR, 9)
    expect(await rows()).toEqual([row('connected:1', TODAY, 3, NOW + 2 * HOUR), row('connected:2', TODAY, 4, NOW + 3 * HOUR), row('store-a', TODAY, 15, NOW), row('store-b', TODAY, 700, NOW + HOUR)])
  })
})

describe('what the card is given', () => {
  it('the connected shop\'s days of its own product, never another\'s', async () => {
    await db.batch([...[[5, 27], [3, 21], [1, 15], [0, 2]].map(([back, n]) => level('store-a', back!, n!)), ...[4, 2, 1].map(back => level('store-b', back, 700)), level('store-a', 2, 88, 7)])
    await connect('store-a')
    expect(await stockDaysFor(db, reorder)).toEqual([{ date: '2026-11-11', left: 27 }, { date: '2026-11-13', left: 21 }, { date: '2026-11-15', left: 15 }, { date: TODAY, left: 12 }])
    await connect('store-c')
    expect(await stockDaysFor(db, reorder)).toBeUndefined()
    await connect(null)
    expect(await stockDaysFor(db, reorder)).toBeUndefined()
  })

  it('a store connected to read only has its line from its own checks, and the next such store starts its own', async () => {
    await connect(null)
    for (const [back, left] of [[3, 21], [2, 18], [1, 15]] as const) await check(NOW - back * DAY, left)
    expect((await stockDaysFor(db, reorder))?.map(d => d.left)).toEqual([21, 18, 15, 12])
    await connect(null, 2)
    expect(await stockDaysFor(db, reorder)).toBeUndefined()
  })

  it('on Today: none until three days are recorded, then the line, and never on another card', async () => {
    await connect('store-a')
    const { key } = await addSlot({ claimed: NOW, localDate: TODAY, time: '07:30', state: 'ended', text: 'found 2 things', ended: NOW + 60_000 })
    const at = { iso: new Date(NOW).toISOString(), ms: NOW }
    const card = (id: string, over: object) => ({ id, sev: '#b97a14', area: 'Stock', since: null, foundAt: at, routineRun: 'run', cost: null, costNote: '', ...over })
    const low = card('p_low', { key: 'low-stock', ...reorderCard(reorder, WORDS), reorder })
    const other = card('p_other', { key: 'oversold', title: 'Oversold', sub: 's', number: 2, next: 'n', found: [], sources: [] })
    await db.batch([low, other].map(c => db.prepare('INSERT INTO today_items (id, key, local_date, slot_key, run_id, item_json, claimed_at_ms, created_at_ms) VALUES (?, ?, ?, ?, ?, ?, ?, ?)').bind(c.id, (c as unknown as { key: string }).key, TODAY, key, 'run', JSON.stringify(c), NOW, NOW)))
    const days = async () => (await todayStore({ db }).read(NOW + HOUR)).items.filter(i => ['p_low', 'p_other'].includes(i.id)).map(i => [i.id, 'stockDays' in i, i.stockDays?.map(d => d.left)])
    await db.batch([level('store-a', 2, 18), level('store-a', 1, 15)])
    expect(await days()).toEqual([['p_low', false, undefined], ['p_other', false, undefined]])
    await level('store-a', 3, 21).run()
    expect(await days()).toEqual([['p_low', true, [21, 18, 15, 12]], ['p_other', false, undefined]])
  })
})

it('a day goes after 16 days and no sooner, so yesterday\'s card still has all it draws', async () => {
  await db.batch([14, 15, 16, 17].map(back => level('store-a', back, back)))
  const registry = tables.filter(t => t.name === 'stock_day_levels')
  const deps = { db, bucket: env.FILES, at: { actorId: 'm_system', requestId: 'req-stock-days', nowMs: NOW + 1 }, clock: () => NOW + 1, registry } as unknown as Parameters<typeof planRetention>[0]
  await runRetention(deps, await planRetention(deps, { periods: periodsFor(registry) }))
  expect((await rows()).map(r => r.available)).toEqual([15, 14])
})
